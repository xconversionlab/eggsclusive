import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { getSql, dbSource } from "./db";
import { getAuthSecret, getOperationsApiKey, getTwoFactorStatusConfig, getReservedRazorpayConfig } from "./config.server";
import { getCustomerSessionWithSql, isSameOriginRequest, requestCustomerOtp, verifyCustomerOtp } from "./customer-otp.server";
import { evaluateDeliveryEligibility, validateCoordinates } from "./delivery-eligibility.server";
import { reconcilePendingPrepaid } from "./prepaid.server";
import { dairyOrderError } from "./order-rules";

type Row = Record<string, unknown>;

function secret(): string {
  return getAuthSecret();
}

export function apiJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const encryptionKey = () => createHash("sha256").update(`delivery-otp|${secret()}`).digest();

function encryptOtp(otp: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(otp, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url")).join(".");
}

function decryptOtp(value: string): string {
  const [ivText, tagText, ciphertextText] = value.split(".");
  if (!ivText || !tagText || !ciphertextText) throw new Error("invalid_encrypted_otp");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8");
}

export function matchesDeliveryOtp(encrypted: string, input: unknown): boolean {
  if (typeof input !== "string" || !/^\d{6}$/.test(input)) return false;
  try {
    const expected = decryptOtp(encrypted);
    return expected.length === 6 && timingSafeEqual(Buffer.from(expected), Buffer.from(input));
  } catch { return false; }
}

export async function validateDeliveryOtp(sql: Awaited<ReturnType<typeof getSql>>, orderId: string, encrypted: string, input: unknown, actor: string) {
  const attempts = await sql.query<{ count: number }>(
    "select count(*)::int as count from native_order_events where order_id=$1 and note='Invalid delivery OTP attempt' and created_at > now() - interval '10 minutes'", [orderId]);
  if (Number(attempts[0]?.count ?? 0) >= 5) return "Too many wrong OTP attempts. Try again in 10 minutes.";
  if (matchesDeliveryOtp(encrypted, input)) return null;
  await sql.query("insert into native_order_events(id,order_id,from_status,to_status,note,actor) values($1,$2,'out_for_delivery','out_for_delivery','Invalid delivery OTP attempt',$3)", [randomUUID(), orderId, actor]);
  return "Enter the correct 6-digit delivery OTP from the customer.";
}

function requirePersistentDatabase() {
  if (dbSource !== "neon") {
    throw new Error("persistent_database_not_configured");
  }
}

export async function requestPhoneOtp(phoneInput: unknown, requesterInput: unknown = "native-android") {
  return requestCustomerOtp(phoneInput, requesterInput);
}

export async function verifyPhoneOtp(phoneInput: unknown, codeInput: unknown, nameInput: unknown) {
  return verifyCustomerOtp(phoneInput, codeInput, nameInput);
}

export type NativeCustomer = { id: string; name: string; phone: string };

export async function authenticateNativeRequestWithSql(
  sql: Awaited<ReturnType<typeof getSql>>,
  request: Request,
): Promise<NativeCustomer | null> {
  const match = /^Bearer\s+([A-Za-z0-9_-]{30,})$/i.exec(request.headers.get("authorization") ?? "");
  if (match) {
    const rows = await sql.query<NativeCustomer>(
      `select c.id, c.name, c.phone
         from native_customer_sessions s
         join native_customers c on c.id = s.customer_id
        where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()
        limit 1`,
      [tokenDigest(match[1])],
    );
    if (!rows[0]) return null;
    await sql.query("update native_customer_sessions set last_seen_at = now() where token_hash = $1", [tokenDigest(match[1])]);
    return rows[0];
  }
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && !isSameOriginRequest(request)) {
    return null;
  }
  return getCustomerSessionWithSql(sql, request);
}

export async function authenticateNativeRequest(request: Request): Promise<NativeCustomer | null> {
  const sql = await getSql();
  return authenticateNativeRequestWithSql(sql, request);
}

function safeAddress(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const text = (key: string, max: number) => typeof value[key] === "string" ? (value[key] as string).trim().slice(0, max) : "";
  const pincode = text("pincode", 6);
  const city = text("city", 60);
  const door = text("door", 80);
  const street = text("street", 120);
  const area = text("area", 120);
  const label = text("label", 40) || "Home";
  const landmark = text("landmark", 120);
  const deliveryInstructions = text("deliveryInstructions", 240);
  const rawLatitude = typeof value.latitude === "number" && Number.isFinite(value.latitude) ? value.latitude : null;
  const rawLongitude = typeof value.longitude === "number" && Number.isFinite(value.longitude) ? value.longitude : null;
  if (!door || !street || !area || !city || !/^\d{6}$/.test(pincode)) return null;
  if ((rawLatitude === null) !== (rawLongitude === null)) return null;
  if (rawLatitude !== null && (Math.abs(rawLatitude) > 90 || Math.abs(rawLongitude!) > 180)) return null;
  const coords = rawLatitude !== null && rawLongitude !== null ? validateCoordinates(rawLatitude, rawLongitude) : null;
  return { label, door, street, area, landmark, deliveryInstructions, city, pincode,
    latitude: coords ? coords.latitude : null, longitude: coords ? coords.longitude : null,
    line: [door, street, area, landmark].filter(Boolean).join(", ") };
}

const ORDER_STATUS_LABEL: Record<string, string> = {
  placed: "order placed",
  accepted: "delivery partner allocated",
  preparing: "order is being prepared",
  out_for_delivery: "out for delivery",
  delivered: "delivered",
  cancelled: "cancelled",
};

export async function dispatchOrderStatusSms(
  sql: Awaited<ReturnType<typeof getSql>>,
  orderId: string,
  phone: string,
  status: string,
): Promise<"submitted" | "failed" | "not_configured"> {
  const outboxId = randomUUID();
  const statusLabel = ORDER_STATUS_LABEL[status] ?? status;
  const vars = { orderId, status: statusLabel };
  const config = getTwoFactorStatusConfig();
  if (!config) {
    await sql.query(
      "insert into native_sms_outbox (id, order_id, recipient, template_kind, template_vars, status, error) values ($1,$2,$3,'order_status',$4::jsonb,'not_configured','2Factor transactional order-status template ID is not configured')",
      [outboxId, orderId, phone, JSON.stringify(vars)],
    );
    return "not_configured";
  }

  await sql.query(
    "insert into native_sms_outbox (id, order_id, recipient, template_kind, template_vars, status) values ($1,$2,$3,'order_status',$4::jsonb,'queued')",
    [outboxId, orderId, phone, JSON.stringify(vars)],
  );

  try {
    const response = await fetch("https://2factor.in/API/V1/ADDON_SERVICES/SEND/TSMS", {
      method: "POST",
      headers: {
        "X-API-Key": config.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        to: phone,
        template_id: config.statusTemplateId,
        var1: orderId,
        var2: statusLabel,
      }),
      signal: AbortSignal.timeout(12000),
    });
    const body = (await response.json().catch(() => ({}))) as {
      Status?: string;
      Details?: string;
      message?: string;
    };
    const accepted = response.ok && String(body.Status ?? "").trim().toLowerCase() === "success";
    await sql.query(
      "update native_sms_outbox set status = $2, provider_message_id = $3, error = $4, updated_at = now() where id = $1",
      [
        outboxId,
        accepted ? "submitted" : "failed",
        accepted ? (typeof body.Details === "string" ? body.Details.slice(0, 120) : null) : null,
        accepted
          ? null
          : (typeof body.Details === "string"
              ? body.Details.slice(0, 240)
              : typeof body.message === "string"
                ? body.message.slice(0, 240)
                : "2Factor did not accept the order-status SMS."),
      ],
    );
    return accepted ? "submitted" : "failed";
  } catch (error) {
    await sql.query(
      "update native_sms_outbox set status = 'failed', error = $2, updated_at = now() where id = $1",
      [outboxId, error instanceof Error ? error.message.slice(0, 240) : "2Factor transactional SMS request failed"],
    );
    return "failed";
  }
}

export type NativeCatalogItem = {
  productKey: string;
  productName: string;
  iconEmoji: string;
  unitPricePaise: number;
  packLabel: string;
  enabled: boolean;
  sortOrder: number;
  maxPerOrder: number;
};

async function readNativeCatalog(sql: Awaited<ReturnType<typeof getSql>>) {
  const rows = await sql.query<Row>(
    "select product_key, product_name, icon_emoji, unit_price_paise, pack_label, enabled, sort_order, max_per_order from native_product_catalog order by sort_order asc, product_name asc",
  );
  const products: NativeCatalogItem[] = rows.map((row) => ({
    productKey: String(row.product_key),
    productName: String(row.product_name || row.product_key),
    iconEmoji: String(row.icon_emoji || "📦"),
    unitPricePaise: Number(row.unit_price_paise ?? 0),
    packLabel: String(row.pack_label ?? ""),
    enabled: Boolean(row.enabled) && Number(row.unit_price_paise ?? 0) > 0,
    sortOrder: Number(row.sort_order ?? 100),
    maxPerOrder: Number(row.max_per_order ?? 60),
  }));
  const byKey = new Map(products.map((product) => [product.productKey, product]));
  const toLegacy = (key: string, fallback: { unitPricePaise: number; packLabel: string; enabled: boolean }) => {
    const row = byKey.get(key);
    return row ? { unitPricePaise: row.unitPricePaise, packLabel: row.packLabel, enabled: row.enabled } : fallback;
  };
  return {
    products,
    egg: toLegacy("egg", { unitPricePaise: 700, packLabel: "per egg", enabled: false }),
    water: toLegacy("water", { unitPricePaise: 3000, packLabel: "20-litre can", enabled: false }),
    milk: toLegacy("milk", { unitPricePaise: 0, packLabel: "", enabled: false }),
    curd: toLegacy("curd", { unitPricePaise: 0, packLabel: "", enabled: false }),
  };
}

export async function getNativeCatalog() {
  requirePersistentDatabase();
  const sql = await getSql();
  return { ok: true as const, catalog: await readNativeCatalog(sql) };
}

export async function getOperationsNativeCatalog(request: Request) {
  requirePersistentDatabase();
  if (!isOperationsRequest(request)) {
    return { ok: false as const, status: 401, error: "Operations authorization failed." };
  }
  const sql = await getSql();
  return { ok: true as const, catalog: await readNativeCatalog(sql) };
}

export async function updateOperationsNativeCatalog(request: Request, body: unknown) {
  requirePersistentDatabase();
  if (!isOperationsRequest(request)) return { ok: false as const, status: 401, error: "Operations authorization failed." };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid product catalogue." };
  const value = body as Record<string, unknown>;
  const products = Array.isArray(value.products) ? value.products : null;
  if (!products || products.length < 1 || products.length > 100) {
    return { ok: false as const, status: 400, error: "Provide between 1 and 100 catalogue products." };
  }
  const sql = await getSql();
  const seen = new Set<string>();
  for (const item of products) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false as const, status: 400, error: "Invalid product entry." };
    const row = item as Record<string, unknown>;
    const key = typeof row.productKey === "string" ? row.productKey.trim().toLowerCase() : "";
    const productName = typeof row.productName === "string" ? row.productName.trim().slice(0, 60) : "";
    const iconEmoji = typeof row.iconEmoji === "string" ? row.iconEmoji.trim().slice(0, 12) : "📦";
    const unitPricePaise = Number(row.unitPricePaise);
    const packLabel = typeof row.packLabel === "string" ? row.packLabel.trim().slice(0, 60) : "";
    const enabled = row.enabled === true;
    const sortOrder = Number.isInteger(row.sortOrder) ? Number(row.sortOrder) : 100;
    const maxPerOrder = Number.isInteger(row.maxPerOrder) ? Number(row.maxPerOrder) : 60;
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(key) || seen.has(key)) {
      return { ok: false as const, status: 400, error: "Product IDs must be unique lowercase letters, numbers and underscores." };
    }
    seen.add(key);
    if (!productName || !iconEmoji || !Number.isInteger(unitPricePaise) || unitPricePaise < 0 || unitPricePaise > 100000000 ||
        sortOrder < 0 || sortOrder > 10000 || maxPerOrder < 1 || maxPerOrder > 500) {
      return { ok: false as const, status: 400, error: `Enter valid details for ${key}.` };
    }
    if (enabled && (unitPricePaise < 1 || !packLabel)) {
      return { ok: false as const, status: 400, error: `Set a positive price and pack size before enabling ${productName}.` };
    }
    await sql.query(
      `insert into native_product_catalog
        (product_key, product_name, icon_emoji, unit_price_paise, pack_label, enabled, sort_order, max_per_order, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,now())
       on conflict (product_key) do update set
         product_name=excluded.product_name, icon_emoji=excluded.icon_emoji,
         unit_price_paise=excluded.unit_price_paise, pack_label=excluded.pack_label,
         enabled=excluded.enabled, sort_order=excluded.sort_order,
         max_per_order=excluded.max_per_order, updated_at=now()`,
      [key, productName, iconEmoji, unitPricePaise, packLabel, enabled, sortOrder, maxPerOrder],
    );
    await sql.query(
      `insert into native_vendor_inventory(vendor_id,product_key,stock_units,low_stock_at,available)
       select id,$1,0,10,false from native_vendors on conflict(vendor_id,product_key) do nothing`,
      [key],
    );
  }
  return { ok: true as const, catalog: await readNativeCatalog(sql) };
}

export async function createNativeOrder(request: Request, body: unknown) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid order details." };
  }
  const value = body as Record<string, unknown>;
  const eggQuantity = Number(value.eggQuantity ?? (value.productType === "egg" ? value.quantity : 0));
  const waterCanQuantity = Number(value.waterCanQuantity ?? (value.productType === "water_can" ? value.quantity : 0));
  const milkQuantity = Number(value.milkQuantity ?? 0);
  const curdQuantity = Number(value.curdQuantity ?? 0);
  const rawAdditionalItems = Array.isArray(value.additionalItems) ? value.additionalItems : [];
  const addressId = typeof value.addressId === "string" && value.addressId.trim() ? value.addressId.trim().slice(0, 80) : null;
  const explicitAddress = safeAddress(value.address);
  const emptyBottlesToReturn = value.emptyBottlesToReturn !== false;
  const floorCount = Number.isInteger(value.floorCount) ? Number(value.floorCount) : 0;
  const requestedPaymentMethod =
    typeof value.paymentMethod === "string" && value.paymentMethod.trim()
      ? value.paymentMethod.trim().toLowerCase()
      : "cash_on_delivery";
  if (requestedPaymentMethod !== "razorpay") {
    return { ok: false as const, status: 400, error: "Prepaid Razorpay orders only. Update the customer app to pay online." };
  }
  const paymentConfig = getReservedRazorpayConfig();
  if (!paymentConfig?.keyId.startsWith("rzp_live_") || !paymentConfig.webhookSecret) {
    return { ok: false as const, status: 503, error: "Online payment is temporarily unavailable. Please try again later." };
  }

  if (!Number.isInteger(eggQuantity) || eggQuantity < 0 || (eggQuantity > 0 && eggQuantity < 10) || eggQuantity > 360) {
    return { ok: false as const, status: 400, error: "When ordering eggs, select at least 10 (up to 360 per order)." };
  }
  if (!Number.isInteger(waterCanQuantity) || waterCanQuantity < 0 || waterCanQuantity > 30 ||
      !Number.isInteger(milkQuantity) || milkQuantity < 0 || milkQuantity > 60 ||
      !Number.isInteger(curdQuantity) || curdQuantity < 0 || curdQuantity > 60 ||
      rawAdditionalItems.length > 20 ||
      (!addressId && !explicitAddress) || floorCount < 0 || floorCount > 100) {
    return { ok: false as const, status: 400, error: "Choose valid product quantities and complete the delivery address." };
  }

  const sql = await getSql();
  await reconcilePendingPrepaid(sql, customer.id);
  const existing = await sql.query<Row>("select id from native_orders where customer_id=$1 and payment_method='razorpay' and payment_status='pending' and status='placed' limit 1", [customer.id]);
  if (existing[0]) return { ok: false as const, status: 409, error: "You have an unpaid checkout. Open Orders to continue payment before placing another order." };
  let address = explicitAddress;
  if (addressId) {
    const savedRows = await sql.query<Row>(
      `select label, door, street, area, landmark, coalesce(delivery_instructions, '') as delivery_instructions, city, pincode, latitude, longitude
         from native_customer_addresses
        where id = $1 and customer_id = $2
        limit 1`,
      [addressId, customer.id],
    );
    const saved = savedRows[0];
    if (!saved) {
      return { ok: false as const, status: 403, error: "Selected delivery address was not found for your account." };
    }
    const coords = validateCoordinates(
      saved.latitude === null ? null : Number(saved.latitude),
      saved.longitude === null ? null : Number(saved.longitude),
    );
    address = {
      label: String(saved.label || "Home"),
      door: String(saved.door || ""),
      street: String(saved.street || ""),
      area: String(saved.area || ""),
      landmark: String(saved.landmark || ""),
      deliveryInstructions: typeof value.deliveryInstructions === "string"
        ? value.deliveryInstructions.trim().slice(0, 240)
        : String(saved.delivery_instructions || ""),
      city: String(saved.city || ""),
      pincode: String(saved.pincode || ""),
      latitude: coords ? coords.latitude : null,
      longitude: coords ? coords.longitude : null,
      line: [saved.door, saved.street, saved.area, saved.landmark].filter(Boolean).map(String).join(", "),
    };
  }
  if (!address) {
    return { ok: false as const, status: 400, error: "Complete the delivery address before placing an order." };
  }
  const deliveryCoords = validateCoordinates(address.latitude, address.longitude);
  if (!deliveryCoords) {
    return {
      ok: false as const,
      status: 400,
      error: "Please pin your delivery location on the map to verify serviceability.",
    };
  }

  const catalog = await readNativeCatalog(sql);
  if (eggQuantity > 0 && !catalog.egg.enabled) {
    return { ok: false as const, status: 409, error: "Eggs are currently unavailable. Please refresh the catalogue." };
  }
  if (waterCanQuantity > 0 && !catalog.water.enabled) {
    return { ok: false as const, status: 409, error: "Water cans are currently unavailable. Please refresh the catalogue." };
  }
  const catalogByKey = new Map(catalog.products.map((product) => [product.productKey, product]));
  const additionalQuantities = new Map<string, number>();
  for (const raw of rawAdditionalItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false as const, status: 400, error: "Invalid additional product selection." };
    }
    const item = raw as Record<string, unknown>;
    const key = typeof item.productKey === "string" ? item.productKey.trim() : "";
    const quantity = Number(item.quantity);
    const product = catalogByKey.get(key);
    if (!product || ["egg", "water"].includes(key) || !product.enabled ||
        !Number.isInteger(quantity) || quantity < 0 || quantity > product.maxPerOrder) {
      return { ok: false as const, status: 400, error: "One of the selected products is unavailable or has an invalid quantity." };
    }
    if (quantity > 0) additionalQuantities.set(key, (additionalQuantities.get(key) ?? 0) + quantity);
  }
  for (const [productKey, quantity] of additionalQuantities) {
    const product = catalogByKey.get(productKey)!;
    if (quantity > product.maxPerOrder) {
      return { ok: false as const, status: 400, error: `Maximum quantity for ${product.productName} is ${product.maxPerOrder} per order.` };
    }
  }
  if (eggQuantity + waterCanQuantity + milkQuantity + curdQuantity === 0 && additionalQuantities.size === 0) {
    return { ok: false as const, status: 400, error: "Select at least one available product." };
  }
  for (const [key, quantity] of Object.entries({ egg: eggQuantity, water: waterCanQuantity, milk: milkQuantity, curd: curdQuantity })) {
    const product = catalogByKey.get(key);
    if (quantity > 0 && (!product?.enabled || quantity + (additionalQuantities.get(key) ?? 0) > product.maxPerOrder)) {
      return { ok: false as const, status: 409, error: "A selected product is unavailable or exceeds its current order limit. Refresh the catalogue." };
    }
    if (quantity > 0 && additionalQuantities.has(key)) return { ok: false as const, status: 400, error: "Duplicate product selection." };
  }
  const additionalLines = [...additionalQuantities.entries()].map(([productKey, quantity]) => {
    const product = catalogByKey.get(productKey)!;
    return {
      productKey,
      productName: product.productName,
      iconEmoji: product.iconEmoji,
      packLabel: product.packLabel,
      unitPricePaise: product.unitPricePaise,
      quantity,
      lineTotalPaise: product.unitPricePaise * quantity,
    };
  });
  if (milkQuantity > 0 && !catalog.milk.enabled) {
    return { ok: false as const, status: 409, error: "Milk is not available yet. Please refresh the product list." };
  }
  if (curdQuantity > 0 && !catalog.curd.enabled) {
    return { ok: false as const, status: 409, error: "Curd is not available yet. Please refresh the product list." };
  }

  const eligibility = await evaluateDeliveryEligibility(sql, {
    latitude: deliveryCoords.latitude,
    longitude: deliveryCoords.longitude,
    quantities: {
      egg: eggQuantity,
      water: waterCanQuantity,
      milk: milkQuantity,
      curd: curdQuantity,
      ...Object.fromEntries(additionalQuantities),
    },
    requireInventory: true,
  });
  if (!eligibility.deliverable || !eligibility.selectedVendor) {
    return {
      ok: false as const,
      status: 409,
      error: eligibility.customerMessage,
    };
  }
  const assigned = eligibility.selectedVendor;

  // Prices come from the server-side catalogue, never from the customer request.
  const eggUnitPricePaise = eggQuantity > 0 ? catalog.egg.unitPricePaise : Math.max(1, catalog.egg.unitPricePaise);
  const waterCanUnitPricePaise = catalog.water.unitPricePaise;
  const milkUnitPricePaise = milkQuantity > 0 ? catalog.milk.unitPricePaise : 0;
  const curdUnitPricePaise = curdQuantity > 0 ? catalog.curd.unitPricePaise : 0;
  const bottleDepositPaise = waterCanQuantity > 0 && !emptyBottlesToReturn ? waterCanQuantity * 15000 : 0;
  const floorDeliveryChargePaise = 0;
  const additionalItemsTotalPaise = additionalLines.reduce((sum, item) => sum + item.lineTotalPaise, 0);
  const totalPaise =
    eggQuantity * eggUnitPricePaise + waterCanQuantity * waterCanUnitPricePaise +
    milkQuantity * milkUnitPricePaise + curdQuantity * curdUnitPricePaise +
    additionalItemsTotalPaise + bottleDepositPaise + floorDeliveryChargePaise;
  const dairyPaise = milkQuantity * milkUnitPricePaise + curdQuantity * curdUnitPricePaise +
    additionalLines.filter(line => ["milk", "curd"].includes(line.productKey)).reduce((sum, line) => sum + line.lineTotalPaise, 0);
  const dairyError = dairyOrderError(eggQuantity, waterCanQuantity, dairyPaise);
  if (dairyError) return { ok: false as const, status: 400, error: dairyError };
  if (totalPaise <= 0) {
    return { ok: false as const, status: 400, error: "The order total must be greater than zero." };
  }

  // Atomically reserve inventory for every requested SKU before creating the order.
  const reserved: Array<{ productKey: string; qty: number }> = [];
  const requestedLines: Array<{ productKey: string; qty: number }> = [
    { productKey: "egg", qty: eggQuantity },
    { productKey: "water", qty: waterCanQuantity },
    { productKey: "milk", qty: milkQuantity },
    { productKey: "curd", qty: curdQuantity },
    ...additionalLines.map((item) => ({ productKey: item.productKey, qty: item.quantity })),
  ];
  for (const line of requestedLines) {
    if (line.qty <= 0) continue;
    const deducted = await sql.query<Row>(
      `update native_vendor_inventory
          set stock_units = stock_units - $3, updated_at = now()
        where vendor_id = $1 and product_key = $2 and available = true and stock_units >= $3
          and exists (select 1 from native_product_catalog p where p.product_key=$2 and p.enabled=true)
        returning stock_units`,
      [assigned.id, line.productKey, line.qty],
    );
    if (!deducted[0]) {
      for (const prior of reserved) {
        await sql.query(
          `update native_vendor_inventory
              set stock_units = stock_units + $3, updated_at = now()
            where vendor_id = $1 and product_key = $2`,
          [assigned.id, prior.productKey, prior.qty],
        );
      }
      return {
        ok: false as const,
        status: 409,
        error: "Partner stock changed just now. Please review your quantities and try again.",
      };
    }
    reserved.push(line);
  }

  const orderId = `EG-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex").toUpperCase()}`;
  const deliveryOtp = String(randomInt(100000, 1000000));
  const deliveryInstructions = typeof value.deliveryInstructions === "string"
    ? value.deliveryInstructions.trim().slice(0, 240)
    : address.deliveryInstructions;
  try {
    await sql.query(
      `insert into native_orders
        (id, customer_id, customer_phone, customer_name, quantity, unit_price_paise, total_paise,
         payment_method, status, vendor_id, partner_shop, partner_name, partner_phone, delivery_otp_encrypted,
         address_label, address_line, city, pincode, latitude, longitude, delivery_instructions,
         delivery_zone_id, delivery_distance_meters, product_type,
         water_can_quantity, milk_quantity, curd_quantity, milk_unit_price_paise, curd_unit_price_paise,
         bottle_deposit_paise, empty_bottles_to_return, floor_count, floor_delivery_charge_paise, payment_status, additional_items)
       values ($1,$2,$3,$4,$5,$6,$7,'razorpay','placed',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,
         'egg',$22,$23,$24,$25,$26,$27,$28,$29,$30,'pending',$31)`,
      [orderId, customer.id, customer.phone, customer.name, eggQuantity, eggUnitPricePaise, totalPaise,
        assigned.id, assigned.name, assigned.name, assigned.phone, encryptOtp(deliveryOtp),
        address.label, address.line, address.city, address.pincode,
        deliveryCoords.latitude, deliveryCoords.longitude, deliveryInstructions,
        assigned.zoneId, assigned.distanceMeters,
        waterCanQuantity, milkQuantity, curdQuantity,
        milkUnitPricePaise, curdUnitPricePaise, bottleDepositPaise, emptyBottlesToReturn,
        floorCount, floorDeliveryChargePaise, JSON.stringify(additionalLines)],
    );
  } catch (err) {
    for (const prior of reserved) {
      await sql.query(
        `update native_vendor_inventory
            set stock_units = stock_units + $3, updated_at = now()
          where vendor_id = $1 and product_key = $2`,
        [assigned.id, prior.productKey, prior.qty],
      );
    }
    if (typeof err === "object" && err && "code" in err && err.code === "23505") return {ok:false as const,status:409,error:"You already have an unpaid checkout. Continue payment from Orders."};
    throw err;
  }
  await sql.query(
    "insert into native_order_events (id, order_id, from_status, to_status, note, actor) values ($1,$2,null,'placed',$3,'customer')",
    [randomUUID(), orderId, `Order placed and routed to ${assigned.name} (${assigned.zoneName})`],
  );
  // Vendor and customer fulfilment only start after captured payment.
  return {
    ok: true as const,
    order: {
      id: orderId,
      createdAt: new Date().toISOString(),
      productType: "egg",
      quantity: eggQuantity,
      eggQuantity,
      waterCanQuantity,
      milkQuantity,
      curdQuantity,
      additionalItems: additionalLines,
      unitPricePaise: eggUnitPricePaise,
      waterCanUnitPricePaise,
      milkUnitPricePaise,
      curdUnitPricePaise,
      bottleDepositPaise,
      emptyBottlesToReturn,
      floorCount,
      floorDeliveryChargePaise,
      totalPaise,
      status: "awaiting_payment",
      payment: "Razorpay · prepaid",
      paymentStatus: "pending",
      partnerName: assigned.name,
      partnerPhone: assigned.phone,
      deliveryOtp: "",
      addressLabel: address.label,
      deliveryInstructions,
      deliveryAddress: [address.line, address.city, address.pincode].join(", "),
      latitude: deliveryCoords.latitude,
      longitude: deliveryCoords.longitude,
      deliveryZoneName: assigned.zoneName,
      deliveryDistanceMeters: assigned.distanceMeters,
    },
  };
}
export async function listNativeOrders(request: Request) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  const sql = await getSql();
  await reconcilePendingPrepaid(sql, customer.id);
  const rows = await sql.query<Row>(
    `select id, created_at, quantity, total_paise, payment_method, payment_status, status, vendor_id, additional_items,
            partner_name, partner_phone, delivery_otp_encrypted, address_label,
            address_line, city, pincode, latitude, longitude, coalesce(delivery_instructions, '') as delivery_instructions,
            delivery_distance_meters, product_type, water_can_quantity, milk_quantity, curd_quantity,
            milk_unit_price_paise, curd_unit_price_paise, bottle_deposit_paise, floor_count,
            floor_delivery_charge_paise, empty_bottles_to_return,
            exists(select 1 from native_wallet_transactions t where t.order_id = native_orders.id and t.transaction_type = 'refund') as refund_applied
       from native_orders
      where customer_id = $1
      order by created_at desc limit 100`,
    [customer.id],
  );
  const orders = [];
  for (const row of rows) {
    const events = await sql.query<Row>(
      "select to_status, note, actor, created_at from native_order_events where order_id = $1 order by created_at asc",
      [row.id],
    );
    orders.push({
      id: row.id,
      createdAt: new Date(String(row.created_at)).getTime(),
      quantity: Number(row.quantity),
      totalPaise: Number(row.total_paise),
      payment: String(row.payment_method) === "cash_on_delivery" ? "Cash on delivery" : String(row.payment_method),
      paymentStatus: String(row.payment_status ?? "pending"),
      status: row.status === "placed" && row.payment_method === "razorpay" && row.payment_status !== "paid" ? "awaiting_payment"
        : row.status === "placed" && !row.vendor_id && events.some(event => String(event.note).startsWith("Vendor declined:")) ? "declined"
        : String(row.status),
      productType: String(row.product_type ?? "egg"),
      eggQuantity: Number(row.quantity),
      waterCanQuantity: Number(row.water_can_quantity ?? 0),
      milkQuantity: Number(row.milk_quantity ?? 0),
      curdQuantity: Number(row.curd_quantity ?? 0),
      additionalItems: Array.isArray(row.additional_items) ? row.additional_items : (typeof row.additional_items === "string" ? JSON.parse(row.additional_items) : []),
      milkUnitPricePaise: Number(row.milk_unit_price_paise ?? 0),
      curdUnitPricePaise: Number(row.curd_unit_price_paise ?? 0),
      bottleDepositPaise: Number(row.bottle_deposit_paise ?? 0),
      floorCount: Number(row.floor_count ?? 0),
      floorDeliveryChargePaise: Number(row.floor_delivery_charge_paise ?? 0),
      emptyBottlesToReturn: Boolean(row.empty_bottles_to_return ?? true),
      refundApplied: Boolean(row.refund_applied),
      partnerName: String(row.partner_name),
      partnerPhone: String(row.partner_phone),
      deliveryOtp: (row.payment_method === "cash_on_delivery" || row.payment_status === "paid") && row.vendor_id && !["cancelled", "delivered"].includes(String(row.status)) ? decryptOtp(String(row.delivery_otp_encrypted)) : "",
      addressLabel: String(row.address_label),
      deliveryInstructions: String(row.delivery_instructions ?? ""),
      deliveryDistanceMeters: row.delivery_distance_meters === null ? null : Number(row.delivery_distance_meters),
      deliveryAddress: [row.address_line, row.city, row.pincode].filter(Boolean).join(", "),
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      events: events.map((event) => ({
        status: event.to_status, note: event.note, at: new Date(String(event.created_at)).getTime(),
      })),
    });
  }
  return { ok: true as const, orders };
}

export async function listNativeCustomerComplaints(request: Request) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `select id, message, status, created_at
       from native_complaints
      where customer_id = $1
      order by created_at desc limit 50`,
    [customer.id],
  );
  return {
    ok: true as const,
    complaints: rows.map((row) => ({
      id: String(row.id),
      message: String(row.message),
      status: String(row.status),
      createdAt: new Date(String(row.created_at)).getTime(),
    })),
  };
}

export async function createNativeComplaint(request: Request, body: unknown) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid support request." };
  }
  const message = typeof (body as Record<string, unknown>).message === "string"
    ? String((body as Record<string, unknown>).message).trim().slice(0, 2000)
    : "";
  if (message.length < 5) return { ok: false as const, status: 400, error: "Please describe your issue in at least five characters." };
  const id = "SUP-" + new Date().toISOString().slice(2, 10).replace(/-/g, "") + "-" + randomBytes(3).toString("hex").toUpperCase();
  const sql = await getSql();
  await sql.query(
    "insert into native_complaints (id, customer_id, customer_name, customer_phone, message) values ($1,$2,$3,$4,$5)",
    [id, customer.id, customer.name, customer.phone, message],
  );
  return { ok: true as const, ticketId: id, status: "open" };
}

export async function saveNativeCustomerAddresses(request: Request, body: unknown) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid addresses." };
  }
  const input = (body as Record<string, unknown>).addresses;
  if (!Array.isArray(input) || input.length > 4) {
    return { ok: false as const, status: 400, error: "You can save up to four delivery addresses." };
  }
  const addresses = input.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const value = item as Record<string, unknown>;
    const address = safeAddress(value);
    if (!address) return null;
    const id = typeof value.id === "string" && value.id.trim() ? value.id.trim().slice(0, 80) : randomUUID();
    return { id, ...address, isDefault: value.isDefault === true };
  });
  if (addresses.some((item) => item === null)) {
    return { ok: false as const, status: 400, error: "One of the saved addresses is incomplete or invalid." };
  }
  const sql = await getSql();
  const ids = addresses.map((item) => item!.id);
  if (ids.length) {
    await sql.query(
      "delete from native_customer_addresses where customer_id = $1 and not (id = any($2::text[]))",
      [customer.id, ids],
    );
  } else {
    await sql.query("delete from native_customer_addresses where customer_id = $1", [customer.id]);
  }
  for (const item of addresses) {
    if (!item) continue;
    await sql.query(
      `insert into native_customer_addresses
        (id, customer_id, label, door, street, area, landmark, delivery_instructions, city, pincode, latitude, longitude, is_default, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
       on conflict (id) do update set
         label = excluded.label, door = excluded.door, street = excluded.street,
         area = excluded.area, landmark = excluded.landmark,
         delivery_instructions = excluded.delivery_instructions, city = excluded.city,
         pincode = excluded.pincode, latitude = excluded.latitude, longitude = excluded.longitude,
         is_default = excluded.is_default, updated_at = now()
       where native_customer_addresses.customer_id = excluded.customer_id`,
      [item.id, customer.id, item.label, item.door, item.street, item.area, item.landmark,
       item.deliveryInstructions, item.city, item.pincode, item.latitude, item.longitude, item.isDefault],
    );
  }
  return { ok: true as const, saved: addresses.length };
}

export async function listNativeCustomerAddresses(request: Request) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `select id, label, door, street, area, landmark, coalesce(delivery_instructions, '') as delivery_instructions,
            city, pincode, latitude, longitude, is_default
       from native_customer_addresses where customer_id = $1 order by is_default desc, created_at asc`,
    [customer.id],
  );
  return {
    ok: true as const,
    addresses: rows.map((row) => ({
      id: String(row.id),
      label: String(row.label),
      door: String(row.door),
      street: String(row.street),
      area: String(row.area),
      landmark: String(row.landmark ?? ""),
      deliveryInstructions: String(row.delivery_instructions ?? ""),
      city: String(row.city),
      pincode: String(row.pincode),
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      isDefault: Boolean(row.is_default),
    })),
  };
}

function isOperationsRequest(request: Request): boolean {
  const expected = getOperationsApiKey();
  const supplied = request.headers.get("x-native-ops-key") ?? "";
  if (!expected || supplied.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

export async function listOperationsNativeOrders(request: Request) {
  requirePersistentDatabase();
  if (!isOperationsRequest(request)) {
    return { ok: false as const, status: 401, error: "Operations authorization failed." };
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `select id, customer_name, customer_phone, quantity, water_can_quantity, milk_quantity, curd_quantity,
            milk_unit_price_paise, curd_unit_price_paise, bottle_deposit_paise,
            total_paise, payment_method, payment_status, status,
            partner_shop, partner_name, partner_phone, address_label, address_line, city, pincode,
            created_at, status_changed_at,
            (select s.status from native_sms_outbox s
              where s.order_id = native_orders.id and s.template_kind = 'order_status'
              order by s.created_at desc limit 1) as notification_status,
            (select s.error from native_sms_outbox s
              where s.order_id = native_orders.id and s.template_kind = 'order_status'
              order by s.created_at desc limit 1) as notification_error
       from native_orders
      order by created_at desc limit 250`,
  );
  return {
    ok: true as const,
    orderStatusSmsConfigured: Boolean(getTwoFactorStatusConfig()),
    orders: rows.map((row) => ({
      id: row.id,
      customerName: row.customer_name,
      phone: row.customer_phone,
      quantity: Number(row.quantity),
      eggQuantity: Number(row.quantity),
      waterCanQuantity: Number(row.water_can_quantity ?? 0),
      milkQuantity: Number(row.milk_quantity ?? 0),
      curdQuantity: Number(row.curd_quantity ?? 0),
      milkUnitPricePaise: Number(row.milk_unit_price_paise ?? 0),
      curdUnitPricePaise: Number(row.curd_unit_price_paise ?? 0),
      bottleDepositPaise: Number(row.bottle_deposit_paise ?? 0),
      totalPaise: Number(row.total_paise),
      payment: row.payment_method,
      paymentStatus: String(row.payment_status ?? "pending"),
      status: row.status,
      partnerShop: row.partner_shop,
      partnerName: row.partner_name,
      partnerPhone: row.partner_phone,
      addressLabel: row.address_label,
      deliveryAddress: [row.address_line, row.city, row.pincode].filter(Boolean).join(", "),
      notificationStatus: row.notification_status ? String(row.notification_status) : "not_configured",
      notificationError: row.notification_error ? String(row.notification_error) : null,
      createdAt: new Date(String(row.created_at)).getTime(),
      statusChangedAt: new Date(String(row.status_changed_at)).getTime(),
    })),
  };
}

export async function getNativeWallet(request: Request) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  const sql = await getSql();
  const wallet = await sql.query<{ balance_paise: number }>(
    "select balance_paise from native_customer_wallets where customer_id = $1 limit 1",
    [customer.id],
  );
  const transactions = await sql.query<Row>(
    `select id, order_id, transaction_type, amount_paise, balance_after_paise, description, created_at
       from native_wallet_transactions where customer_id = $1 order by created_at desc limit 100`,
    [customer.id],
  );
  return {
    ok: true as const,
    balancePaise: Number(wallet[0]?.balance_paise ?? 0),
    transactions: transactions.map((row) => ({
      id: row.id,
      orderId: row.order_id,
      type: row.transaction_type,
      amountPaise: Number(row.amount_paise),
      balanceAfterPaise: Number(row.balance_after_paise),
      description: row.description,
      createdAt: new Date(String(row.created_at)).getTime(),
    })),
  };
}

export async function listOperationsNativeComplaints(request: Request) {
  requirePersistentDatabase();
  if (!isOperationsRequest(request)) {
    return { ok: false as const, status: 401, error: "Operations authorization failed." };
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `select id, customer_name, customer_phone, message, status, created_at, updated_at
       from native_complaints order by created_at desc limit 250`,
  );
  return { ok: true as const, complaints: rows };
}

export async function updateNativeOrderStatus(orderId: string, request: Request, body: unknown) {
  requirePersistentDatabase();
  if (!isOperationsRequest(request)) {
    return { ok: false as const, status: 401, error: "Operations authorization failed." };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid status update." };
  const value = body as Record<string, unknown>;
  const status = typeof value.status === "string" ? value.status : "";
  const allowed = new Set(["accepted", "preparing", "out_for_delivery", "delivered", "cancelled"]);
  if (!allowed.has(status)) return { ok: false as const, status: 400, error: "Unsupported status." };
  const sql = await getSql();
  const current = await sql.query<{ status: string; payment_status: string; payment_method: string; delivery_otp_encrypted: string; customer_id: string; total_paise: number }>(
    "select status, payment_status, payment_method, delivery_otp_encrypted, customer_id, total_paise from native_orders where id = $1 limit 1",
    [orderId],
  );
  if (!current[0]) return { ok: false as const, status: 404, error: "Order not found." };
  if (current[0].status === "cancelled") {
    return { ok: true as const, orderId, status: "cancelled", refundApplied: false, notification: "already_cancelled" };
  }
  if (current[0].status === "delivered") {
    return { ok: false as const, status: 409, error: "A delivered order cannot be cancelled or moved backwards." };
  }
  if (current[0].payment_method === "razorpay" && current[0].payment_status !== "paid") {
    return { ok: false as const, status: 409, error: "Awaiting verified prepaid payment." };
  }
  if (status === "delivered") {
    if (current[0].status !== "out_for_delivery") return { ok: false as const, status: 409, error: "Order must be out for delivery." };
    const issue = await validateDeliveryOtp(sql, orderId, current[0].delivery_otp_encrypted, value.deliveryOtp, "operations");
    if (issue) return { ok: false as const, status: 400, error: issue };
  }
  const note = typeof value.note === "string" ? value.note.trim().slice(0, 240) : "";
  const updated = await sql.query<{ customer_phone: string }>(
    `update native_orders
        set status = $2, updated_at = now(), status_changed_at = now()
      where id = $1 and status not in ('cancelled', 'delivered')
      returning customer_phone`,
    [orderId, status],
  );
  if (!updated[0]) return { ok: false as const, status: 409, error: "Order status changed elsewhere. Refresh and try again." };
  await sql.query(
    "insert into native_order_events (id, order_id, from_status, to_status, note, actor) values ($1,$2,$3,$4,$5,'operations')",
    [randomUUID(), orderId, current[0].status, status, note],
  );

  let refundApplied = false;
  if (status === "cancelled" && current[0].payment_status === "paid") {
    const wallet = await sql.query<{ balance_paise: number }>(
      `insert into native_customer_wallets (customer_id, balance_paise, updated_at)
       values ($1,$2,now())
       on conflict (customer_id) do update
         set balance_paise = native_customer_wallets.balance_paise + excluded.balance_paise,
             updated_at = now()
       returning balance_paise`,
      [current[0].customer_id, Number(current[0].total_paise)],
    );
    const balance = Number(wallet[0]?.balance_paise ?? 0);
    await sql.query(
      `insert into native_wallet_transactions
        (id, customer_id, order_id, transaction_type, amount_paise, balance_after_paise, description)
       values ($1,$2,$3,'refund',$4,$5,$6)
       on conflict (order_id, transaction_type) do nothing`,
      [randomUUID(), current[0].customer_id, orderId, Number(current[0].total_paise), balance, "Refund for cancelled order " + orderId],
    );
    refundApplied = true;
  }

  const notification = await dispatchOrderStatusSms(sql, orderId, updated[0].customer_phone, status);
  return { ok: true as const, orderId, status, refundApplied, notification };
}
