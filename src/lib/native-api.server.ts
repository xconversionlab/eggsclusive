import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { getSql, dbSource } from "./db";
import { requestCustomerOtp, verifyCustomerOtp } from "./customer-otp.server";

type Row = Record<string, unknown>;
function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function secret(): string {
  const value = env("NATIVE_AUTH_SECRET");
  if (!value || value.length < 32) throw new Error("native_auth_not_configured");
  return value;
}

export function apiJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

type RazorpayOrder = {
  id: string;
  amount: number;
  currency: string;
  status: string;
};

function razorpayCredentials() {
  const keyId = env("RAZORPAY_KEY_ID");
  const keySecret = env("RAZORPAY_KEY_SECRET");
  const webhookSecret = env("RAZORPAY_WEBHOOK_SECRET");
  if (!keyId || !keySecret) throw new Error("razorpay_not_configured");
  if (!/^rzp_live_[A-Za-z0-9]+$/.test(keyId)) {
    throw new Error("razorpay_live_key_id_invalid");
  }
  return { keyId, keySecret, webhookSecret };
}

async function razorpayRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { keyId, keySecret } = razorpayCredentials();
  const response = await fetch(`https://api.razorpay.com/v1/${path.replace(/^\/+/, "")}`, {
    ...init,
    headers: {
      Authorization: "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64"),
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    signal: init.signal ?? AbortSignal.timeout(15000),
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: { description?: string } };
  if (!response.ok) {
    console.error("[razorpay] API request rejected", {
      path,
      status: response.status,
      description: payload.error?.description?.slice(0, 180) ?? "Provider request failed",
    });
    throw new Error("razorpay_request_failed");
  }
  return payload;
}

function constantTimeHexEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function markRazorpayPaymentPaid(
  sql: Awaited<ReturnType<typeof getSql>>,
  razorpayOrderId: string,
  paymentId: string,
): Promise<{ marked: boolean; orderId: string | null }> {
  const rows = await sql.query<Row>(
    `update native_orders
        set payment_status = 'paid', razorpay_payment_id = $2, payment_verified_at = now(), updated_at = now()
      where razorpay_order_id = $1 and payment_method = 'razorpay' and payment_status in ('created','failed','pending')
      returning id, customer_phone`,
    [razorpayOrderId, paymentId],
  );
  if (!rows[0]) {
    const existing = await sql.query<Row>(
      "select id, payment_status from native_orders where razorpay_order_id = $1 and payment_method = 'razorpay' limit 1",
      [razorpayOrderId],
    );
    if (!existing[0]) return { marked: false, orderId: null };
    return { marked: false, orderId: String(existing[0].id) };
  }
  const orderId = String(rows[0].id);
  await sql.query(
    "insert into native_order_events (id, order_id, from_status, to_status, note, actor) values ($1,$2,'placed','placed','Razorpay payment captured','payment_gateway')",
    [randomUUID(), orderId],
  );
  await dispatchOrderStatusSms(sql, orderId, String(rows[0].customer_phone), "placed");
  return { marked: true, orderId };
}

export async function verifyRazorpayPayment(request: Request, body: unknown) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid payment verification details." };
  }
  const value = body as Record<string, unknown>;
  const localOrderId = typeof value.orderId === "string" ? value.orderId.trim() : "";
  const paymentId = typeof value.razorpay_payment_id === "string" ? value.razorpay_payment_id.trim() : "";
  const suppliedOrderId = typeof value.razorpay_order_id === "string" ? value.razorpay_order_id.trim() : "";
  const signature = typeof value.razorpay_signature === "string" ? value.razorpay_signature.trim() : "";
  if (!localOrderId || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !/^order_[A-Za-z0-9]+$/.test(suppliedOrderId) || !signature) {
    return { ok: false as const, status: 400, error: "Payment details are incomplete." };
  }

  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select id, razorpay_order_id, total_paise, payment_status from native_orders where id=$1 and customer_id=$2 and payment_method='razorpay' limit 1",
    [localOrderId, customer.id],
  );
  const order = rows[0];
  if (!order || String(order.razorpay_order_id ?? "") !== suppliedOrderId) {
    return { ok: false as const, status: 404, error: "Payment order not found." };
  }
  if (String(order.payment_status) === "paid") {
    return { ok: true as const, orderId: localOrderId, paymentStatus: "paid", alreadyVerified: true };
  }

  const { keySecret } = razorpayCredentials();
  const expected = createHmac("sha256", keySecret).update(`${String(order.razorpay_order_id)}|${paymentId}`).digest("hex");
  if (!constantTimeHexEqual(expected, signature)) {
    return { ok: false as const, status: 400, error: "Razorpay payment signature verification failed." };
  }

  let payment = await razorpayRequest<{
    id: string; order_id: string; amount: number; currency: string; status: string; captured: boolean;
  }>(`payments/${paymentId}`);
  if (payment.order_id !== suppliedOrderId ||
      Number(payment.amount) !== Number(order.total_paise) ||
      payment.currency !== "INR") {
    return { ok: false as const, status: 400, error: "Payment details do not match this order." };
  }
  // Support accounts configured for manual capture as well as automatic capture.
  if (payment.status === "authorized" && payment.captured !== true) {
    payment = await razorpayRequest<typeof payment>(`payments/${paymentId}/capture`, {
      method: "POST",
      body: JSON.stringify({ amount: Number(order.total_paise), currency: "INR" }),
    });
  }
  if (payment.status !== "captured" || payment.captured !== true) {
    return { ok: false as const, status: 409, error: "Payment is not captured yet. Your order will remain unconfirmed until capture is complete." };
  }
  await markRazorpayPaymentPaid(sql, suppliedOrderId, paymentId);
  return { ok: true as const, orderId: localOrderId, paymentStatus: "paid" };
}

export async function handleRazorpayWebhook(rawBody: string, signature: string | null, eventId: string | null) {
  requirePersistentDatabase();
  const { webhookSecret } = razorpayCredentials();
  if (!webhookSecret) throw new Error("razorpay_webhook_not_configured");
  if (!signature || !eventId || eventId.length > 200) {
    return { ok: false as const, status: 400, error: "Webhook signature or event ID is missing." };
  }
  const expected = createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  if (!constantTimeHexEqual(expected, signature)) {
    return { ok: false as const, status: 400, error: "Webhook signature verification failed." };
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return { ok: false as const, status: 400, error: "Invalid webhook payload." };
  }
  const eventType = typeof payload.event === "string" ? payload.event : "";
  const sql = await getSql();
  const seen = await sql.query<{ event_id: string }>(
    "insert into razorpay_webhook_events(event_id,event_type) values($1,$2) on conflict(event_id) do nothing returning event_id",
    [eventId, eventType || "unknown"],
  );
  if (!seen[0]) return { ok: true as const, duplicate: true };

  try {
    const entityRoot = payload.payload && typeof payload.payload === "object"
      ? payload.payload as Record<string, unknown>
      : {};
    const paymentRoot = entityRoot.payment && typeof entityRoot.payment === "object"
      ? entityRoot.payment as Record<string, unknown>
      : {};
    const paymentEntity = paymentRoot.entity && typeof paymentRoot.entity === "object"
      ? paymentRoot.entity as Record<string, unknown>
      : {};
    const orderRoot = entityRoot.order && typeof entityRoot.order === "object"
      ? entityRoot.order as Record<string, unknown>
      : {};
    const orderEntity = orderRoot.entity && typeof orderRoot.entity === "object"
      ? orderRoot.entity as Record<string, unknown>
      : {};
    if (eventType === "payment.captured" || eventType === "order.paid") {
      const paymentId = String(paymentEntity.id ?? "");
      const razorpayOrderId = String(paymentEntity.order_id ?? orderEntity.id ?? "");
      const amount = Number(paymentEntity.amount ?? orderEntity.amount_paid ?? 0);
      const currency = String(paymentEntity.currency ?? orderEntity.currency ?? "");
      const captured = eventType === "order.paid" || paymentEntity.status === "captured" || paymentEntity.captured === true;
      if (razorpayOrderId && captured) {
        const rows = await sql.query<Row>(
          "select id,total_paise from native_orders where razorpay_order_id=$1 and payment_method='razorpay' limit 1",
          [razorpayOrderId],
        );
        if (rows[0]) {
          if (amount !== Number(rows[0].total_paise) || currency !== "INR") {
            throw new Error("razorpay_webhook_amount_mismatch");
          }
          if (paymentId) await markRazorpayPaymentPaid(sql, razorpayOrderId, paymentId);
        }
      }
    } else if (eventType === "payment.failed") {
      const razorpayOrderId = String(paymentEntity.order_id ?? "");
      if (razorpayOrderId) {
        await sql.query(
          "update native_orders set payment_status='failed', updated_at=now() where razorpay_order_id=$1 and payment_method='razorpay' and payment_status in ('created','failed','pending')",
          [razorpayOrderId],
        );
      }
    } else if (eventType === "refund.processed" || eventType === "refund.failed") {
      const refundRoot = entityRoot.refund && typeof entityRoot.refund === "object"
        ? entityRoot.refund as Record<string, unknown>
        : {};
      const refundEntity = refundRoot.entity && typeof refundRoot.entity === "object"
        ? refundRoot.entity as Record<string, unknown>
        : {};
      const paymentId = String(refundEntity.payment_id ?? "");
      if (paymentId) {
        await sql.query(
          "update native_orders set payment_status=$2, updated_at=now() where razorpay_payment_id=$1 and payment_status='refund_pending'",
          [paymentId, eventType === "refund.processed" ? "refunded" : "refund_failed"],
        );
      }
    }
    return { ok: true as const, received: true };
  } catch (error) {
    await sql.query("delete from razorpay_webhook_events where event_id=$1", [eventId]);
    throw error;
  }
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

function readCustomerCookie(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const value = part.trim();
    const separator = value.indexOf("=");
    if (separator < 0 || value.slice(0, separator) !== "spencers_customer_session") continue;
    try {
      const token = decodeURIComponent(value.slice(separator + 1));
      return /^[A-Za-z0-9_-]{30,}$/.test(token) ? token : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function authenticateNativeRequest(request: Request): Promise<NativeCustomer | null> {
  const bearer = /^Bearer\s+([A-Za-z0-9_-]{30,})$/i.exec(request.headers.get("authorization") ?? "");
  const token = bearer?.[1] ?? readCustomerCookie(request);
  if (!token) return null;

  // Cookie-authenticated browser mutations must be same-origin. Native clients
  // continue to use their bearer session and do not depend on browser cookies.
  if (!bearer && !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
    const origin = request.headers.get("origin");
    try {
      if (!origin || new URL(origin).origin !== new URL(request.url).origin) return null;
    } catch {
      return null;
    }
  }

  const digest = tokenDigest(token);
  const sql = await getSql();
  const rows = await sql.query<NativeCustomer>(
    `select c.id, c.name, c.phone
       from native_customer_sessions s
       join native_customers c on c.id = s.customer_id
      where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()
      limit 1`,
    [digest],
  );
  if (!rows[0]) return null;
  await sql.query("update native_customer_sessions set last_seen_at = now() where token_hash = $1", [digest]);
  return rows[0];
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
  const rawLatitude = typeof value.latitude === "number" && Number.isFinite(value.latitude) ? value.latitude : null;
  const rawLongitude = typeof value.longitude === "number" && Number.isFinite(value.longitude) ? value.longitude : null;
  if (!door || !street || !area || !city || !/^\d{6}$/.test(pincode)) return null;
  if ((rawLatitude === null) !== (rawLongitude === null)) return null;
  if (rawLatitude !== null && (Math.abs(rawLatitude) > 90 || Math.abs(rawLongitude!) > 180)) return null;
  const hasPin = rawLatitude !== null && rawLongitude !== null && (rawLatitude !== 0 || rawLongitude !== 0);
  return { label, door, street, area, landmark, city, pincode,
    latitude: hasPin ? rawLatitude : null, longitude: hasPin ? rawLongitude : null,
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
  const vars = { orderId, status: ORDER_STATUS_LABEL[status] ?? status };
  const templateId = env("TWOFACTOR_STATUS_TEMPLATE_ID");
  if (!templateId) {
    await sql.query(
      "insert into native_sms_outbox (id, order_id, recipient, template_kind, template_vars, status, error) values ($1,$2,$3,'order_status',$4::jsonb,'not_configured','Transactional DLT template is not configured')",
      [outboxId, orderId, phone, JSON.stringify(vars)],
    );
    return "not_configured";
  }
  await sql.query(
    "insert into native_sms_outbox (id, order_id, recipient, template_kind, template_vars, status) values ($1,$2,$3,'order_status',$4::jsonb,'queued')",
    [outboxId, orderId, phone, JSON.stringify(vars)],
  );
  const apiKey = env("TWOFACTOR_API_KEY");
  if (!apiKey) {
    await sql.query("update native_sms_outbox set status = 'not_configured', error = '2Factor API key is not configured', updated_at = now() where id = $1", [outboxId]);
    return "not_configured";
  }
  try {
    const response = await fetch("https://2factor.in/API/V1/SMS/SEND", {
      method: "POST",
      headers: { "content-type": "application/json", "accept": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify({
        to: phone,
        template_id: templateId,
        var1: vars.orderId,
        var2: vars.status,
      }),
      signal: AbortSignal.timeout(12000),
    });
    const body = await response.json().catch(() => ({})) as {
      status?: string; type?: string; Status?: string; message?: string; session_id?: string;
    };
    const providerStatus = String(body.status ?? body.type ?? body.Status ?? "").toLowerCase();
    const accepted = response.ok && ["success", "sent", "submitted"].includes(providerStatus);
    await sql.query(
      "update native_sms_outbox set status = $2, provider_message_id = $3, error = $4, updated_at = now() where id = $1",
      [outboxId, accepted ? "submitted" : "failed", body.session_id ?? body.message ?? null,
        accepted ? null : (body.message ?? "Provider did not accept the status message.")],
    );
    return accepted ? "submitted" : "failed";
  } catch (error) {
    await sql.query(
      "update native_sms_outbox set status = 'failed', error = $2, updated_at = now() where id = $1",
      [outboxId, error instanceof Error ? error.message.slice(0, 240) : "SMS request failed"],
    );
    return "failed";
  }
}

export type NativeCatalogItem = { unitPricePaise: number; packLabel: string; enabled: boolean };

async function readNativeCatalog(sql: Awaited<ReturnType<typeof getSql>>) {
  const rows = await sql.query<Row>(
    "select product_key, unit_price_paise, pack_label, enabled from native_product_catalog where product_key in ('milk','curd')",
  );
  const byKey = new Map(rows.map((row) => [String(row.product_key), row]));
  const item = (key: "milk" | "curd"): NativeCatalogItem => {
    const row = byKey.get(key);
    return {
      unitPricePaise: Number(row?.unit_price_paise ?? 0),
      packLabel: String(row?.pack_label ?? ""),
      enabled: Boolean(row?.enabled) && Number(row?.unit_price_paise ?? 0) > 0,
    };
  };
  return {
    egg: { unitPricePaise: 700, packLabel: "per egg", enabled: true },
    water: { unitPricePaise: 3000, packLabel: "20-litre can", enabled: true },
    milk: item("milk"),
    curd: item("curd"),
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
  if (!isOperationsRequest(request)) {
    return { ok: false as const, status: 401, error: "Operations authorization failed." };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid product pricing." };
  }
  const value = body as Record<string, unknown>;
  const sql = await getSql();
  for (const key of ["milk", "curd"] as const) {
    const item = value[key];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false as const, status: 400, error: `Missing ${key} pricing details.` };
    }
    const fields = item as Record<string, unknown>;
    const unitPricePaise = Number(fields.unitPricePaise);
    const packLabel = typeof fields.packLabel === "string" ? fields.packLabel.trim().slice(0, 60) : "";
    const enabled = fields.enabled === true;
    if (!Number.isInteger(unitPricePaise) || unitPricePaise < 0 || unitPricePaise > 100000000) {
      return { ok: false as const, status: 400, error: `Enter a valid ${key} price.` };
    }
    if (enabled && (unitPricePaise < 1 || !packLabel)) {
      return { ok: false as const, status: 400, error: `Set a price and pack size before enabling ${key}.` };
    }
    await sql.query(
      `insert into native_product_catalog (product_key, unit_price_paise, pack_label, enabled, updated_at)
       values ($1,$2,$3,$4,now())
       on conflict (product_key) do update set
         unit_price_paise = excluded.unit_price_paise,
         pack_label = excluded.pack_label,
         enabled = excluded.enabled,
         updated_at = now()`,
      [key, unitPricePaise, packLabel, enabled],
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
  const address = safeAddress(value.address);
  const emptyBottlesToReturn = value.emptyBottlesToReturn !== false;
  const floorCount = Number.isInteger(value.floorCount) ? Number(value.floorCount) : 0;
  const requestedMethod = typeof value.paymentMethod === "string" ? value.paymentMethod : "cash_on_delivery";
  const paymentMethod = requestedMethod === "razorpay" ? "razorpay" : requestedMethod === "cash_on_delivery" ? "cash_on_delivery" : "";
  if (!paymentMethod) return { ok: false as const, status: 400, error: "Unsupported payment method." };

  if (Number.isInteger(eggQuantity) && eggQuantity > 0 && eggQuantity < 10) {
    return { ok: false as const, status: 400, error: "A minimum of 10 eggs is required when ordering eggs." };
  }
  if (!Number.isInteger(eggQuantity) || eggQuantity < 0 || eggQuantity > 360 ||
      !Number.isInteger(waterCanQuantity) || waterCanQuantity < 0 || waterCanQuantity > 30 ||
      !Number.isInteger(milkQuantity) || milkQuantity < 0 || milkQuantity > 60 ||
      !Number.isInteger(curdQuantity) || curdQuantity < 0 || curdQuantity > 60 ||
      eggQuantity + waterCanQuantity + milkQuantity + curdQuantity === 0 ||
      !address || floorCount < 0 || floorCount > 100) {
    return { ok: false as const, status: 400, error: "Choose at least one product and complete the delivery address." };
  }

  const sql = await getSql();
  const catalog = await readNativeCatalog(sql);
  if (milkQuantity > 0 && !catalog.milk.enabled) {
    return { ok: false as const, status: 409, error: "Milk is not available yet. Please refresh the product list." };
  }
  if (curdQuantity > 0 && !catalog.curd.enabled) {
    return { ok: false as const, status: 409, error: "Curd is not available yet. Please refresh the product list." };
  }

  const eggUnitPricePaise = catalog.egg.unitPricePaise;
  const waterCanUnitPricePaise = catalog.water.unitPricePaise;
  const milkUnitPricePaise = milkQuantity > 0 ? catalog.milk.unitPricePaise : 0;
  const curdUnitPricePaise = curdQuantity > 0 ? catalog.curd.unitPricePaise : 0;
  const bottleDepositPaise = waterCanQuantity > 0 && !emptyBottlesToReturn ? waterCanQuantity * 15000 : 0;
  const floorDeliveryChargePaise = 0;
  const totalPaise =
    eggQuantity * eggUnitPricePaise + waterCanQuantity * waterCanUnitPricePaise +
    milkQuantity * milkUnitPricePaise + curdQuantity * curdUnitPricePaise +
    bottleDepositPaise + floorDeliveryChargePaise;
  if (totalPaise <= 0) {
    return { ok: false as const, status: 400, error: "The order total must be greater than zero." };
  }

  const orderId = `EG-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex").toUpperCase()}`;
  const deliveryOtp = String(randomInt(100000, 1000000));
  let razorpayOrder: RazorpayOrder | null = null;
  if (paymentMethod === "razorpay") {
    try {
      razorpayOrder = await razorpayRequest<RazorpayOrder>("orders", {
        method: "POST",
        body: JSON.stringify({
          amount: totalPaise,
          currency: "INR",
          receipt: orderId,
          notes: { local_order_id: orderId, customer_id: customer.id },
        }),
      });
      if (!razorpayOrder.id || razorpayOrder.amount !== totalPaise || razorpayOrder.currency !== "INR") {
        throw new Error("razorpay_order_response_invalid");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const status = message === "razorpay_not_configured" ? 503 : 502;
      return {
        ok: false as const,
        status,
        error: status === 503
          ? "Online payments are not configured yet. Please choose cash on delivery."
          : "Razorpay could not create this payment. Please try again or choose cash on delivery.",
      };
    }
  }
  const paymentStatus = paymentMethod === "razorpay" ? "created" : "pending";
  await sql.query(
    `insert into native_orders
      (id, customer_id, customer_phone, customer_name, quantity, unit_price_paise, total_paise,
       payment_method, status, partner_shop, partner_name, partner_phone, delivery_otp_encrypted,
       address_label, address_line, city, pincode, latitude, longitude, product_type,
       water_can_quantity, milk_quantity, curd_quantity, milk_unit_price_paise, curd_unit_price_paise,
       bottle_deposit_paise, empty_bottles_to_return, floor_count, floor_delivery_charge_paise,
       payment_status, razorpay_order_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'placed',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
       'egg',$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`,
    [orderId, customer.id, customer.phone, customer.name, eggQuantity, eggUnitPricePaise, totalPaise,
      paymentMethod, "", "", "", encryptOtp(deliveryOtp), address.label, address.line, address.city, address.pincode,
      address.latitude, address.longitude, waterCanQuantity, milkQuantity, curdQuantity,
      milkUnitPricePaise, curdUnitPricePaise, bottleDepositPaise, emptyBottlesToReturn,
      floorCount, floorDeliveryChargePaise, paymentStatus, razorpayOrder?.id ?? null],
  );
  if (paymentMethod === "cash_on_delivery") {
    await sql.query(
      "insert into native_order_events (id, order_id, from_status, to_status, note, actor) values ($1,$2,null,'placed','Order placed by customer','customer')",
      [randomUUID(), orderId],
    );
    await dispatchOrderStatusSms(sql, orderId, customer.phone, "placed");
  } else {
    await sql.query(
      "insert into native_order_events (id, order_id, from_status, to_status, note, actor) values ($1,$2,null,'placed','Order created; awaiting Razorpay payment','customer')",
      [randomUUID(), orderId],
    );
  }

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
      unitPricePaise: eggUnitPricePaise,
      waterCanUnitPricePaise,
      milkUnitPricePaise,
      curdUnitPricePaise,
      bottleDepositPaise,
      emptyBottlesToReturn,
      floorCount,
      floorDeliveryChargePaise,
      totalPaise,
      status: "placed",
      payment: paymentMethod === "razorpay" ? "Razorpay" : "Cash on delivery",
      paymentStatus,
      partnerName: "",
      partnerPhone: "",
      deliveryOtp: deliveryOtp,
      addressLabel: address.label,
      deliveryAddress: [address.line, address.city, address.pincode].join(", "),
    },
    ...(razorpayOrder ? {
      razorpay: {
        keyId: razorpayCredentials().keyId,
        orderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
      },
    } : {}),
  };
}

export async function listNativeOrders(request: Request) {
  requirePersistentDatabase();
  const customer = await authenticateNativeRequest(request);
  if (!customer) return { ok: false as const, status: 401, error: "Please log in again." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `select id, created_at, quantity, total_paise, payment_method, payment_status, status,
            partner_name, partner_phone, delivery_otp_encrypted, address_label,
            address_line, city, pincode, product_type, water_can_quantity, milk_quantity, curd_quantity,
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
      status: String(row.status),
      productType: String(row.product_type ?? "egg"),
      eggQuantity: Number(row.quantity),
      waterCanQuantity: Number(row.water_can_quantity ?? 0),
      milkQuantity: Number(row.milk_quantity ?? 0),
      curdQuantity: Number(row.curd_quantity ?? 0),
      milkUnitPricePaise: Number(row.milk_unit_price_paise ?? 0),
      curdUnitPricePaise: Number(row.curd_unit_price_paise ?? 0),
      bottleDepositPaise: Number(row.bottle_deposit_paise ?? 0),
      floorCount: Number(row.floor_count ?? 0),
      floorDeliveryChargePaise: Number(row.floor_delivery_charge_paise ?? 0),
      emptyBottlesToReturn: Boolean(row.empty_bottles_to_return ?? true),
      refundApplied: Boolean(row.refund_applied),
      partnerName: String(row.partner_name),
      partnerPhone: String(row.partner_phone),
      deliveryOtp: decryptOtp(String(row.delivery_otp_encrypted)),
      addressLabel: String(row.address_label),
      deliveryAddress: [row.address_line, row.city, row.pincode].filter(Boolean).join(", "),
      events: events.map((event) => ({
        status: event.to_status, note: event.note, at: new Date(String(event.created_at)).getTime(),
      })),
    });
  }
  return { ok: true as const, orders };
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
        (id, customer_id, label, door, street, area, landmark, city, pincode, latitude, longitude, is_default, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
       on conflict (id) do update set
         label = excluded.label, door = excluded.door, street = excluded.street,
         area = excluded.area, landmark = excluded.landmark, city = excluded.city,
         pincode = excluded.pincode, latitude = excluded.latitude, longitude = excluded.longitude,
         is_default = excluded.is_default, updated_at = now()
       where native_customer_addresses.customer_id = excluded.customer_id`,
      [item.id, customer.id, item.label, item.door, item.street, item.area, item.landmark,
       item.city, item.pincode, item.latitude, item.longitude, item.isDefault],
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
    `select id, label, door, street, area, landmark, city, pincode, latitude, longitude, is_default
       from native_customer_addresses where customer_id = $1 order by is_default desc, created_at asc`,
    [customer.id],
  );
  return { ok: true as const, addresses: rows };
}

function isOperationsRequest(request: Request): boolean {
  const expected = env("NATIVE_OPS_API_KEY");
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
            total_paise, payment_method, status,
            partner_shop, partner_name, partner_phone, address_label, address_line, city, pincode,
            created_at, status_changed_at
       from native_orders
      order by created_at desc limit 250`,
  );
  return {
    ok: true as const,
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
      status: row.status,
      partnerShop: row.partner_shop,
      partnerName: row.partner_name,
      partnerPhone: row.partner_phone,
      addressLabel: row.address_label,
      deliveryAddress: [row.address_line, row.city, row.pincode].filter(Boolean).join(", "),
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
  const current = await sql.query<{
    status: string; payment_status: string; customer_id: string; total_paise: number;
    payment_method: string; razorpay_payment_id: string | null; razorpay_refund_id: string | null;
  }>(
    "select status, payment_status, customer_id, total_paise, payment_method, razorpay_payment_id, razorpay_refund_id from native_orders where id = $1 limit 1",
    [orderId],
  );
  if (!current[0]) return { ok: false as const, status: 404, error: "Order not found." };
  if (current[0].status === "cancelled") {
    return { ok: true as const, orderId, status: "cancelled", refundApplied: false, notification: "already_cancelled" };
  }
  if (current[0].status === "delivered") {
    return { ok: false as const, status: 409, error: "A delivered order cannot be cancelled or moved backwards." };
  }
  if (current[0].payment_method === "razorpay" && current[0].payment_status !== "paid" && status !== "cancelled") {
    return { ok: false as const, status: 409, error: "This Razorpay order cannot be processed until its payment is confirmed." };
  }
  const note = typeof value.note === "string" ? value.note.trim().slice(0, 240) : "";

  let razorpayRefundId = current[0].razorpay_refund_id;
  if (status === "cancelled" && current[0].payment_status === "paid" && current[0].payment_method === "razorpay") {
    if (!current[0].razorpay_payment_id) {
      return { ok: false as const, status: 409, error: "The Razorpay payment reference is missing. Do not cancel this order manually; contact support." };
    }
    if (!razorpayRefundId) {
      try {
        const refund = await razorpayRequest<{ id: string }>(
          `payments/${current[0].razorpay_payment_id}/refund`,
          {
            method: "POST",
            headers: { "X-Refund-Idempotency": `refund-${orderId}` },
            body: JSON.stringify({ amount: Number(current[0].total_paise), notes: { local_order_id: orderId } }),
          },
        );
        razorpayRefundId = refund.id;
        if (!razorpayRefundId) throw new Error("razorpay_refund_response_invalid");
      } catch {
        return { ok: false as const, status: 502, error: "Razorpay could not confirm the refund request. The order has not been cancelled; retry or check Razorpay Payments before trying again." };
      }
    }
  }

  const updated = await sql.query<{ customer_phone: string }>(
    `update native_orders
        set status = $2,
            payment_status = case when $3::text is not null then 'refund_pending' else payment_status end,
            razorpay_refund_id = coalesce($3, razorpay_refund_id),
            updated_at = now(), status_changed_at = now()
      where id = $1 and status not in ('cancelled', 'delivered')
      returning customer_phone`,
    [orderId, status, razorpayRefundId && current[0].payment_method === "razorpay" ? razorpayRefundId : null],
  );
  if (!updated[0]) return { ok: false as const, status: 409, error: "Order status changed elsewhere. Refresh and try again." };
  await sql.query(
    "insert into native_order_events (id, order_id, from_status, to_status, note, actor) values ($1,$2,$3,$4,$5,'operations')",
    [randomUUID(), orderId, current[0].status, status, note],
  );

  let refundApplied = false;
  if (status === "cancelled" && current[0].payment_status === "paid" && current[0].payment_method === "cash_on_delivery") {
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
  return {
    ok: true as const, orderId, status, refundApplied, notification,
    ...(razorpayRefundId ? { razorpayRefundId, refundStatus: "refund_pending" } : {}),
  };
}
