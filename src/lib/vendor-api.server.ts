import { randomBytes, randomUUID } from "node:crypto";
import { getSql, dbSource, type Sql } from "./db";
import { isSuperAdminRequest } from "./superadmin-auth.server";
import { requestPhoneOtp, verifyPhoneOtp, tokenDigest, dispatchOrderStatusSms, validateDeliveryOtp } from "./native-api.server";
import { isSameOriginRequest, normalizeIndianPhone } from "./customer-otp.server";
import { evaluateDeliveryEligibility, validateCoordinates } from "./delivery-eligibility.server";
import { reconcilePendingPrepaid } from "./prepaid.server";

type Row = Record<string, unknown>;
export type Vendor = {
  id: string;
  name: string;
  phone: string;
  status: "pending" | "approved" | "suspended";
  servicePincodes: string[];
  acceptingOrders: boolean;
  opensAt: string;
  closesAt: string;
  shopLatitude: number | null;
  shopLongitude: number | null;
  shopAddress: string;
  priority: number;
};

const VENDOR_SESSION_COOKIE = "spencers_vendor_session";
const VENDOR_SESSION_DAYS = 30;

function requirePersistentDatabase() {
  if (dbSource !== "neon") throw new Error("persistent_database_not_configured");
}
function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const split = part.trim().indexOf("=");
    if (split < 0) continue;
    if (part.trim().slice(0, split) === name) {
      try {
        return decodeURIComponent(part.trim().slice(split + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function vendorSessionCookie(token: string) {
  return `${VENDOR_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${VENDOR_SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearVendorSessionCookie() {
  return `${VENDOR_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export function vendorAuthJson(body: unknown, status = 200, headers?: HeadersInit) {
  const output = new Headers(headers);
  output.set("Cache-Control", "no-store, private");
  output.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers: output });
}

function bearerToken(request: Request) {
  const match = /^Bearer\s+([A-Za-z0-9_-]{30,})$/i.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}
function extractVendorToken(request: Request): { token: string; viaCookie: boolean } | null {
  const bearer = bearerToken(request);
  if (bearer) return { token: bearer, viaCookie: false };
  const cookie = readCookie(request, VENDOR_SESSION_COOKIE);
  if (cookie && /^[A-Za-z0-9_-]{30,}$/.test(cookie)) {
    return { token: cookie, viaCookie: true };
  }
  return null;
}
function mapVendor(row: Row): Vendor {
  const coords = validateCoordinates(
    row.shop_latitude === null || row.shop_latitude === undefined ? null : Number(row.shop_latitude),
    row.shop_longitude === null || row.shop_longitude === undefined ? null : Number(row.shop_longitude),
  );
  return {
    id: String(row.id),
    name: String(row.name),
    phone: String(row.phone),
    status: String(row.status) as Vendor["status"],
    servicePincodes: Array.isArray(row.service_pincodes) ? row.service_pincodes.map(String) : [],
    acceptingOrders: Boolean(row.accepting_orders),
    opensAt: String(row.opens_at ?? "05:00"),
    closesAt: String(row.closes_at ?? "14:00"),
    shopLatitude: coords ? coords.latitude : null,
    shopLongitude: coords ? coords.longitude : null,
    shopAddress: String(row.shop_address ?? ""),
    priority: Number(row.priority ?? 100),
  };
}
async function authenticateVendor(request: Request) {
  const extracted = extractVendorToken(request);
  if (!extracted) return null;
  if (extracted.viaCookie) {
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD" && !isSameOriginRequest(request)) {
      return null;
    }
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select v.id,v.name,v.phone,v.status,v.service_pincodes,v.accepting_orders,v.opens_at,v.closes_at," +
    "v.shop_latitude,v.shop_longitude,coalesce(v.shop_address,'') as shop_address,coalesce(v.priority,100) as priority " +
    "from native_vendor_sessions s join native_vendors v on v.id=s.vendor_id " +
    "where s.token_hash=$1 and s.revoked_at is null and s.expires_at>now() limit 1",
    [tokenDigest(extracted.token)],
  );
  const row = rows[0];
  if (!row || row.status !== "approved") return null;
  await sql.query("update native_vendor_sessions set last_seen_at=now() where token_hash=$1", [tokenDigest(extracted.token)]);
  return { vendor: mapVendor(row) };
}

async function writeCoverageAuditLog(
  sql: Sql,
  params: {
    actorType: "superadmin" | "vendor" | "system";
    actorId: string;
    action: string;
    vendorId?: string | null;
    zoneId?: string | null;
    requestId?: string | null;
    details?: Record<string, unknown>;
  },
) {
  await sql.query(
    `insert into native_coverage_audit_logs
      (id, actor_type, actor_id, action, vendor_id, zone_id, request_id, details)
     values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
    [
      randomUUID(),
      params.actorType,
      params.actorId,
      params.action,
      params.vendorId ?? null,
      params.zoneId ?? null,
      params.requestId ?? null,
      JSON.stringify(params.details ?? {}),
    ],
  );
}

// Public applications can only create a pending account; never mutate an existing vendor.
export async function registerVendor(body: unknown) {
  requirePersistentDatabase();
  return registerVendorWithSql(await getSql(), body);
}

export async function registerVendorWithSql(sql: Sql, body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid application." };
  const value = body as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const phone = normalizeIndianPhone(value.phone);
  const address = typeof value.shopAddress === "string" ? value.shopAddress.trim() : "";
  const rawPins = Array.isArray(value.servicePincodes) ? value.servicePincodes : [];
  const pins = [...new Set(rawPins.filter((v): v is string => typeof v === "string" && /^\d{6}$/.test(v)))];
  if (name.length < 2 || name.length > 100 || !phone || address.length < 5 || address.length > 240 || pins.length < 1 || pins.length > 20 || rawPins.length > 20 || rawPins.some(v => typeof v !== "string" || !/^\d{6}$/.test(v))) {
    return { ok: false as const, status: 400, error: "Enter a shop name, valid mobile number, complete shop address and at least one six-digit service pincode." };
  }
  // One statement creates the application and all initial inventory rows atomically.
  const rows = await sql.query<Row>(
    `with application as (
       insert into native_vendors(id,name,phone,status,service_pincodes,accepting_orders,shop_address,priority)
       values($1,$2,$3,'pending',$4,false,$5,100)
       on conflict(phone) do nothing returning id
     ), inventory as (
       insert into native_vendor_inventory(vendor_id,product_key,stock_units,low_stock_at,available)
       select application.id,c.product_key,0,10,false from application cross join native_product_catalog c
       on conflict(vendor_id,product_key) do nothing returning vendor_id
     ) select id from application`,
    ["VN-" + randomUUID(), name, phone, pins, address],
  );
  if (!rows.length) return { ok: false as const, status: 409, error: "An application or account already exists for this number. Use sign in to check access." };
  return { ok: true as const, status: "pending", message: "Application submitted. Super Admin approval is required before signing in." };
}

export async function requestVendorOtp(phoneInput: unknown, requester: unknown) {
  requirePersistentDatabase();
  const phone = normalizeIndianPhone(phoneInput);
  if (!phone) return { ok: false as const, status: 400, error: "Enter a valid 10-digit Indian mobile number." };
  const sql = await getSql();
  const rows = await sql.query<Row>("select status from native_vendors where phone=$1 limit 1", [phone]);
  if (!rows[0]) {
    return { ok: false as const, status: 403, error: "This mobile number is not registered as a Spencer's vendor." };
  }
  if (rows[0].status !== "approved") {
    return { ok: false as const, status: 403, error: rows[0].status === "pending" ? "Your vendor account is awaiting approval." : "This vendor account is suspended. Contact platform operations." };
  }
  return requestPhoneOtp(phone, "vendor:" + (typeof requester === "string" ? requester.slice(0, 120) : "native-app"));
}

export async function verifyVendorOtp(phoneInput: unknown, code: unknown, _name: unknown) {
  requirePersistentDatabase();
  const phone = normalizeIndianPhone(phoneInput);
  if (!phone) return { ok: false as const, status: 400, error: "Enter a valid 10-digit Indian mobile number." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at," +
    "shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority " +
    "from native_vendors where phone=$1 limit 1",
    [phone],
  );
  if (!rows[0]) {
    return { ok: false as const, status: 403, error: "This mobile number is not registered as a Spencer's vendor." };
  }
  const vendor = mapVendor(rows[0]);
  if (vendor.status !== "approved") {
    return { ok: false as const, status: 403, error: vendor.status === "pending" ? "Your vendor account is awaiting approval." : "This vendor account is suspended. Contact platform operations." };
  }

  // Preserve an existing customer name when a phone number is shared by a vendor and customer.
  const existingCustomer = await sql.query<{ name: string }>(
    "select name from native_customers where phone=$1 limit 1",
    [phone],
  );
  const verified = await verifyPhoneOtp(phone, code, existingCustomer[0]?.name || vendor.name);
  if (!verified.ok) return verified;

  const token = randomBytes(32).toString("base64url");
  await sql.query(
    "insert into native_vendor_sessions(token_hash,vendor_id,expires_at) values($1,$2,now()+interval '30 days')",
    [tokenDigest(token), vendor.id],
  );
  await sql.query("update native_customer_sessions set revoked_at=now() where token_hash=$1", [tokenDigest(verified.token)]);
  return { ok: true as const, token, vendor, expiresInSeconds: VENDOR_SESSION_DAYS * 86400 };
}

export async function getVendorSession(request: Request) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  return { ok: true as const, vendor: auth.vendor };
}

export async function listVendorOrders(request: Request) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  const sql = await getSql();
  await reconcilePendingPrepaid(sql, auth.vendor.id, "vendor");
  const rows = await sql.query<Row>(
    "select id,customer_name,customer_phone,quantity,unit_price_paise,water_can_quantity,milk_quantity,curd_quantity," +
    "milk_unit_price_paise,curd_unit_price_paise,bottle_deposit_paise,additional_items,empty_bottles_to_return,total_paise," +
    "payment_method,payment_status,status,address_label,address_line,city,pincode,latitude,longitude," +
    "coalesce(delivery_instructions,'') as delivery_instructions,delivery_distance_meters,created_at,status_changed_at " +
    ",vendor_id, exists(select 1 from native_order_events e where e.order_id=native_orders.id and e.actor='vendor:'||$1 and e.note like 'Vendor declined:%') as declined_by_vendor " +
    "from native_orders where (vendor_id=$1 or exists(select 1 from native_order_events e where e.order_id=native_orders.id and e.actor='vendor:'||$1 and e.note like 'Vendor declined:%')) and (payment_method<>'razorpay' or payment_status='paid') order by created_at desc limit 250",
    [auth.vendor.id],
  );
  return {
    ok: true as const,
    orders: rows.map((row) => {
      const coords = validateCoordinates(
        row.latitude === null || row.latitude === undefined ? null : Number(row.latitude),
        row.longitude === null || row.longitude === undefined ? null : Number(row.longitude),
      );
      return {
        id: String(row.id),
        customerName: String(row.customer_name),
        phone: String(row.customer_phone),
        eggQuantity: Number(row.quantity ?? 0),
        eggUnitPricePaise: Number(row.unit_price_paise ?? 700),
        waterCanQuantity: Number(row.water_can_quantity ?? 0),
        milkQuantity: Number(row.milk_quantity ?? 0),
        curdQuantity: Number(row.curd_quantity ?? 0),
        additionalItems: Array.isArray(row.additional_items) ? row.additional_items : (typeof row.additional_items === "string" ? JSON.parse(row.additional_items) : []),
        milkUnitPricePaise: Number(row.milk_unit_price_paise ?? 0),
        curdUnitPricePaise: Number(row.curd_unit_price_paise ?? 0),
        bottleDepositPaise: Number(row.bottle_deposit_paise ?? 0),
        emptyBottlesToReturn: Boolean(row.empty_bottles_to_return),
        totalPaise: Number(row.total_paise ?? 0),
        paymentMethod: String(row.payment_method),
        paymentStatus: String(row.payment_status),
        status: row.vendor_id !== auth.vendor.id && row.declined_by_vendor ? "declined" : String(row.status),
        addressLabel: String(row.address_label),
        addressLine: String(row.address_line),
        city: String(row.city),
        pincode: String(row.pincode),
        latitude: coords ? coords.latitude : null,
        longitude: coords ? coords.longitude : null,
        deliveryInstructions: String(row.delivery_instructions ?? ""),
        deliveryDistanceMeters: row.delivery_distance_meters === null || row.delivery_distance_meters === undefined
          ? null
          : Number(row.delivery_distance_meters),
        navigationUrl: coords
          ? `https://www.google.com/maps/dir/?api=1&destination=${coords.latitude},${coords.longitude}`
          : null,
        createdAt: new Date(String(row.created_at)).getTime(),
        statusChangedAt: new Date(String(row.status_changed_at)).getTime(),
      };
    }),
  };
}

export async function updateVendorOrderStatus(orderId: string, request: Request, body: unknown) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid order update." };
  const value = body as Record<string, unknown>;
  const status = typeof value.status === "string" ? value.status : "";
  const note = typeof value.note === "string" ? value.note.trim().slice(0, 240) : "";
  const sql = await getSql();
  const current = await sql.query<Row>(
    "select status,payment_status,payment_method,customer_phone,delivery_otp_encrypted from native_orders where id=$1 and vendor_id=$2 limit 1",
    [orderId, auth.vendor.id],
  );
  if (!current[0]) return { ok: false as const, status: 404, error: "Order was not found for this vendor." };
  const previous = String(current[0].status);
  if (current[0].payment_method === "razorpay" && current[0].payment_status !== "paid") return { ok:false as const,status:409,error:"Awaiting verified prepaid payment." };

  if (status === "rejected") {
    if (previous !== "placed") return { ok: false as const, status: 409, error: "Only a new order can be declined." };
    const reason = note || "Vendor unable to fulfil the order";
    const updated = await sql.query<Row>(
      `with released as (
        update native_orders set vendor_id=null,partner_shop='',partner_name='',partner_phone='',updated_at=now(),status_changed_at=now()
        where id=$1 and vendor_id=$2 and status='placed'
        returning id,quantity,water_can_quantity,milk_quantity,curd_quantity,additional_items,delivery_zone_id
      ), lines as (
        select 'egg' as product_key, quantity as qty from released where delivery_zone_id is not null
        union all select 'water',water_can_quantity from released where delivery_zone_id is not null
        union all select 'milk',milk_quantity from released where delivery_zone_id is not null
        union all select 'curd',curd_quantity from released where delivery_zone_id is not null
        union all select j->>'productKey',(j->>'quantity')::integer
          from released r cross join lateral jsonb_array_elements(coalesce(r.additional_items,'[]'::jsonb)) j where r.delivery_zone_id is not null
      ), totals as (select product_key,sum(qty)::integer as qty from lines where qty>0 group by product_key),
      restored as (
        update native_vendor_inventory i set stock_units=i.stock_units+t.qty,updated_at=now()
        from totals t where i.vendor_id=$2 and i.product_key=t.product_key returning i.product_key
      ), audit as (
        insert into native_order_events(id,order_id,from_status,to_status,note,actor)
        select $3,id,'placed','placed',$4,$5 from released returning id
      ) select id from released`,
      [orderId,auth.vendor.id,randomUUID(),"Vendor declined: "+reason,"vendor:"+auth.vendor.id],
    );
    if (!updated[0]) return {ok:false as const,status:409,error:"Order changed elsewhere. Refresh and try again."};
    return { ok: true as const, orderId, status: "declined", assignmentReleased: true };
  }

  const nextByCurrent: Record<string, string> = {
    placed: "accepted", accepted: "preparing", preparing: "out_for_delivery", out_for_delivery: "delivered",
  };
  if (nextByCurrent[previous] !== status) {
    return { ok: false as const, status: 409, error: "This order cannot move to that status. Refresh to see the latest state." };
  }
  if (status === "delivered") {
    const issue = await validateDeliveryOtp(sql, orderId, String(current[0].delivery_otp_encrypted), value.deliveryOtp, "vendor:" + auth.vendor.id);
    if (issue) return {ok:false as const,status:400,error:issue};
  }
  if (status === "delivered" && String(current[0].payment_method) === "cash_on_delivery" &&
      value.cashCollected !== true && value.cashCollected !== false) {
    return { ok: false as const, status: 400, error: "Confirm whether cash was collected before marking delivered." };
  }
  const paymentStatus = status === "delivered" && value.cashCollected === true ? "paid" : String(current[0].payment_status);
  const updated = await sql.query<Row>(
    "update native_orders set status=$3,payment_status=$4,updated_at=now(),status_changed_at=now() " +
    "where id=$1 and vendor_id=$2 and status=$5 returning id",
    [orderId, auth.vendor.id, status, paymentStatus, previous],
  );
  if (!updated[0]) return { ok: false as const, status: 409, error: "Order changed elsewhere. Refresh and try again." };
  await sql.query(
    "insert into native_order_events(id,order_id,from_status,to_status,note,actor) values($1,$2,$3,$4,$5,$6)",
    [randomUUID(), orderId, previous, status, note || "Updated by vendor", "vendor:" + auth.vendor.id],
  );
  const notification = await dispatchOrderStatusSms(sql, orderId, String(current[0].customer_phone), status);
  return { ok: true as const, orderId, status, paymentStatus, notification };
}

export async function getVendorStock(request: Request) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select i.product_key,i.stock_units,i.low_stock_at,(i.available and p.enabled) as available,i.updated_at,p.product_name,p.enabled as catalog_enabled from native_vendor_inventory i join native_product_catalog p on p.product_key=i.product_key where i.vendor_id=$1 order by p.sort_order,p.product_name",
    [auth.vendor.id],
  );
  return { ok: true as const, stock: rows.map((row) => ({
    productKey: String(row.product_key), stockUnits: Number(row.stock_units), lowStockAt: Number(row.low_stock_at),
    available: Boolean(row.available), productName: String(row.product_name || row.product_key), catalogEnabled: Boolean(row.catalog_enabled), updatedAt: new Date(String(row.updated_at)).getTime(),
  })) };
}

export async function updateVendorStock(request: Request, body: unknown) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid stock update." };
  const value = body as Record<string, unknown>;
  const key = typeof value.productKey === "string" ? value.productKey.trim().toLowerCase() : "";
  const stock = Number(value.stockUnits);
  const low = Number(value.lowStockAt);
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(key) || !Number.isInteger(stock) || stock < 0 || stock > 100000 ||
      !Number.isInteger(low) || low < 0 || low > 100000 || typeof value.available !== "boolean") {
    return { ok: false as const, status: 400, error: "Enter valid stock and availability values." };
  }
  const sql = await getSql();
  const product = await sql.query<Row>("select product_key,enabled from native_product_catalog where product_key=$1 limit 1", [key]);
  if (!product[0]) return { ok: false as const, status: 404, error: "Product does not exist in the customer catalogue." };
  if (value.available === true && product[0].enabled !== true) {
    return { ok: false as const, status: 409, error: "This product is disabled by Super Admin. Enable it in the catalogue first." };
  }
  await sql.query(
    "insert into native_vendor_inventory(vendor_id,product_key,stock_units,low_stock_at,available,updated_at) " +
    "values($1,$2,$3,$4,$5,now()) on conflict(vendor_id,product_key) do update set " +
    "stock_units=excluded.stock_units,low_stock_at=excluded.low_stock_at,available=excluded.available,updated_at=now()",
    [auth.vendor.id, key, stock, low, value.available],
  );
  return { ok: true as const, stock: await getVendorStock(request).then((result) => result.ok ? result.stock : []) };
}

export async function updateVendorProfile(request: Request, body: unknown) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid shop settings." };
  const value = body as Record<string, unknown>;
  const accepting = value.acceptingOrders;
  const opensAt = typeof value.opensAt === "string" ? value.opensAt : auth.vendor.opensAt;
  const closesAt = typeof value.closesAt === "string" ? value.closesAt : auth.vendor.closesAt;
  const validTime = (input: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(input);
  if (typeof accepting !== "boolean" || !validTime(opensAt) || !validTime(closesAt)) {
    return { ok: false as const, status: 400, error: "Enter valid opening hours and shop availability." };
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "update native_vendors set accepting_orders=$2,opens_at=$3,closes_at=$4,updated_at=now() " +
    "where id=$1 and status='approved' returning id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at," +
    "shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority",
    [auth.vendor.id, accepting, opensAt, closesAt],
  );
  if (!rows[0]) return { ok: false as const, status: 409, error: "Vendor account is no longer active." };
  return { ok: true as const, vendor: mapVendor(rows[0]) };
}

export async function getVendorCoverage(request: Request) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  const sql = await getSql();
  const [zones, requests] = await Promise.all([
    sql.query<Row>(
      `select id, vendor_id, name, center_latitude, center_longitude, radius_meters,
              enabled, admin_approved, created_at, updated_at
         from native_vendor_delivery_zones
        where vendor_id = $1
        order by created_at desc`,
      [auth.vendor.id],
    ),
    sql.query<Row>(
      `select id, vendor_id, zone_id, request_type, name, center_latitude, center_longitude,
              radius_meters, proposed_enabled, note, status, admin_note, created_at, reviewed_at
         from native_vendor_coverage_requests
        where vendor_id = $1
        order by created_at desc limit 30`,
      [auth.vendor.id],
    ),
  ]);
  return {
    ok: true as const,
    vendor: auth.vendor,
    zones: zones.map((z) => ({
      id: String(z.id),
      vendorId: String(z.vendor_id),
      name: String(z.name),
      centerLatitude: Number(z.center_latitude),
      centerLongitude: Number(z.center_longitude),
      radiusMeters: Number(z.radius_meters),
      enabled: Boolean(z.enabled),
      adminApproved: Boolean(z.admin_approved),
      createdAt: new Date(String(z.created_at)).getTime(),
      updatedAt: new Date(String(z.updated_at)).getTime(),
    })),
    requests: requests.map((r) => ({
      id: String(r.id),
      zoneId: r.zone_id ? String(r.zone_id) : null,
      requestType: String(r.request_type),
      name: String(r.name),
      centerLatitude: Number(r.center_latitude),
      centerLongitude: Number(r.center_longitude),
      radiusMeters: Number(r.radius_meters),
      proposedEnabled: Boolean(r.proposed_enabled),
      note: String(r.note ?? ""),
      status: String(r.status),
      adminNote: String(r.admin_note ?? ""),
      createdAt: new Date(String(r.created_at)).getTime(),
      reviewedAt: r.reviewed_at ? new Date(String(r.reviewed_at)).getTime() : null,
    })),
  };
}

export async function updateVendorLocation(request: Request, body: unknown) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid shop location payload." };
  }
  const value = body as Record<string, unknown>;
  const coords = validateCoordinates(Number(value.shopLatitude), Number(value.shopLongitude));
  if (!coords) {
    return { ok: false as const, status: 400, error: "Pin a valid shop location on the map." };
  }
  const shopAddress = typeof value.shopAddress === "string" ? value.shopAddress.trim().slice(0, 240) : "";
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `update native_vendors
        set shop_latitude = $2, shop_longitude = $3, shop_address = $4, updated_at = now()
      where id = $1 and status = 'approved'
      returning id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at,
                shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority`,
    [auth.vendor.id, coords.latitude, coords.longitude, shopAddress],
  );
  if (!rows[0]) return { ok: false as const, status: 409, error: "Vendor account is no longer active." };
  await writeCoverageAuditLog(sql, {
    actorType: "vendor",
    actorId: auth.vendor.id,
    action: "vendor_location_updated",
    vendorId: auth.vendor.id,
    details: { shopLatitude: coords.latitude, shopLongitude: coords.longitude, shopAddress },
  });
  return { ok: true as const, vendor: mapVendor(rows[0]) };
}

export async function submitVendorCoverageRequest(request: Request, body: unknown) {
  requirePersistentDatabase();
  const auth = await authenticateVendor(request);
  if (!auth) return { ok: false as const, status: 401, error: "Vendor session expired. Sign in again." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid coverage request." };
  }
  const value = body as Record<string, unknown>;
  const requestType = String(value.requestType ?? "create");
  if (!["create", "update", "toggle"].includes(requestType)) {
    return { ok: false as const, status: 400, error: "Unsupported coverage request type." };
  }
  const zoneId = typeof value.zoneId === "string" && value.zoneId.trim() ? value.zoneId.trim() : null;
  const name = typeof value.name === "string" ? value.name.trim().slice(0, 80) : "";
  const coords = validateCoordinates(Number(value.centerLatitude), Number(value.centerLongitude));
  const radiusMeters = Math.round(Number(value.radiusMeters));
  const proposedEnabled = value.proposedEnabled !== false;
  const note = typeof value.note === "string" ? value.note.trim().slice(0, 240) : "";

  if (!name || !coords || !Number.isInteger(radiusMeters) || radiusMeters < 100 || radiusMeters > 50000) {
    return {
      ok: false as const,
      status: 400,
      error: "Provide a zone name, valid center coordinates, and radius between 100m and 50km.",
    };
  }
  const sql = await getSql();
  if (zoneId) {
    const owned = await sql.query<Row>(
      "select id from native_vendor_delivery_zones where id = $1 and vendor_id = $2 limit 1",
      [zoneId, auth.vendor.id],
    );
    if (!owned[0]) {
      return { ok: false as const, status: 404, error: "Delivery zone not found for your shop." };
    }
  } else if (requestType !== "create") {
    return { ok: false as const, status: 400, error: "Select the existing zone to update or toggle." };
  }

  const requestId = "CR-" + randomUUID().slice(0, 12);
  await sql.query(
    `insert into native_vendor_coverage_requests
      (id, vendor_id, zone_id, request_type, name, center_latitude, center_longitude,
       radius_meters, proposed_enabled, note, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending')`,
    [requestId, auth.vendor.id, zoneId, requestType, name, coords.latitude, coords.longitude, radiusMeters, proposedEnabled, note],
  );
  await writeCoverageAuditLog(sql, {
    actorType: "vendor",
    actorId: auth.vendor.id,
    action: "coverage_request_submitted",
    vendorId: auth.vendor.id,
    zoneId,
    requestId,
    details: { requestType, name, radiusMeters, centerLatitude: coords.latitude, centerLongitude: coords.longitude },
  });
  return { ok: true as const, requestId, status: "pending" as const };
}

export async function logoutVendor(request: Request) {
  requirePersistentDatabase();
  const extracted = extractVendorToken(request);
  if (!extracted) return { ok: true as const };
  const sql = await getSql();
  await sql.query("update native_vendor_sessions set revoked_at=now() where token_hash=$1 and revoked_at is null", [tokenDigest(extracted.token)]);
  return { ok: true as const };
}

export async function listSuperAdminVendors(request: Request) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at," +
    "shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority,created_at " +
    "from native_vendors order by coalesce(priority,100) asc, created_at desc",
  );
  return { ok: true as const, vendors: rows.map((row) => ({
    ...mapVendor(row), createdAt: new Date(String(row.created_at)).getTime(),
  })) };
}

export async function createSuperAdminVendor(request: Request, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid vendor details." };
  const value = body as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name.trim().slice(0, 100) : "";
  const digits = typeof value.phone === "string" ? value.phone.replace(/\D/g, "") : "";
  const phone = digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits;
  const pins = Array.isArray(value.servicePincodes)
    ? value.servicePincodes.filter((v): v is string => typeof v === "string" && /^\d{6}$/.test(v)).slice(0, 100)
    : [];
  const shopCoords = value.shopLatitude !== undefined && value.shopLongitude !== undefined
    ? validateCoordinates(Number(value.shopLatitude), Number(value.shopLongitude))
    : null;
  const shopAddress = typeof value.shopAddress === "string" ? value.shopAddress.trim().slice(0, 240) : "";
  const priority = value.priority !== undefined ? Math.round(Number(value.priority)) : 100;
  if (!name || !/^[6-9]\d{9}$/.test(phone) || pins.length === 0 || !Number.isInteger(priority) || priority < 1 || priority > 10000) {
    return { ok: false as const, status: 400, error: "Provide a shop name, valid Indian mobile number and at least one six-digit service pincode." };
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "insert into native_vendors(id,name,phone,status,service_pincodes,accepting_orders,shop_latitude,shop_longitude,shop_address,priority) " +
    "values($1,$2,$3,'pending',$4,false,$5,$6,$7,$8) on conflict(phone) do update set " +
    "name=excluded.name,service_pincodes=excluded.service_pincodes,shop_latitude=coalesce(excluded.shop_latitude,native_vendors.shop_latitude)," +
    "shop_longitude=coalesce(excluded.shop_longitude,native_vendors.shop_longitude),shop_address=case when excluded.shop_address<>'' then excluded.shop_address else native_vendors.shop_address end," +
    "priority=excluded.priority,updated_at=now() " +
    "returning id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at,shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority",
    ["VN-" + randomUUID(), name, "+91" + phone, pins, shopCoords?.latitude ?? null, shopCoords?.longitude ?? null, shopAddress, priority],
  );
  const vendor = mapVendor(rows[0]);
  await sql.query(
    `insert into native_vendor_inventory(vendor_id,product_key,stock_units,low_stock_at,available)
     select $1, product_key, 0, 10, false from native_product_catalog
     on conflict(vendor_id,product_key) do nothing`,
    [vendor.id],
  );
  return { ok: true as const, vendor };
}

export async function setSuperAdminVendorStatus(request: Request, vendorId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const status = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).status : null;
  if (!["pending", "approved", "suspended"].includes(String(status))) return { ok: false as const, status: 400, error: "Unsupported vendor status." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "update native_vendors set status=$2,accepting_orders=case when $2='approved' then accepting_orders else false end,updated_at=now() " +
    "where id=$1 returning id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at," +
    "shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority",
    [vendorId, status],
  );
  if (!rows[0]) return { ok: false as const, status: 404, error: "Vendor not found." };
  if (status !== "approved") await sql.query("update native_vendor_sessions set revoked_at=now() where vendor_id=$1 and revoked_at is null", [vendorId]);
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: status === "suspended" ? "vendor_emergency_suspended" : `vendor_status_${status}`,
    vendorId,
    details: { status },
  });
  return { ok: true as const, vendor: mapVendor(rows[0]) };
}

export async function setSuperAdminVendorLocation(request: Request, vendorId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid vendor location." };
  const value = body as Record<string, unknown>;
  const coords = validateCoordinates(Number(value.shopLatitude), Number(value.shopLongitude));
  if (!coords) return { ok: false as const, status: 400, error: "Enter valid latitude and longitude coordinates." };
  const shopAddress = typeof value.shopAddress === "string" ? value.shopAddress.trim().slice(0, 240) : "";
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "update native_vendors set shop_latitude=$2,shop_longitude=$3,shop_address=$4,updated_at=now() " +
    "where id=$1 returning id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at," +
    "shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority",
    [vendorId, coords.latitude, coords.longitude, shopAddress],
  );
  if (!rows[0]) return { ok: false as const, status: 404, error: "Vendor not found." };
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: "vendor_location_updated",
    vendorId,
    details: { shopLatitude: coords.latitude, shopLongitude: coords.longitude, shopAddress },
  });
  return { ok: true as const, vendor: mapVendor(rows[0]) };
}

export async function setSuperAdminVendorPriority(request: Request, vendorId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const priority = body && typeof body === "object" && !Array.isArray(body)
    ? Math.round(Number((body as Record<string, unknown>).priority))
    : Number.NaN;
  if (!Number.isInteger(priority) || priority < 1 || priority > 10000) {
    return { ok: false as const, status: 400, error: "Priority must be an integer between 1 (highest) and 10000." };
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "update native_vendors set priority=$2,updated_at=now() " +
    "where id=$1 returning id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at," +
    "shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority",
    [vendorId, priority],
  );
  if (!rows[0]) return { ok: false as const, status: 404, error: "Vendor not found." };
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: "vendor_priority_updated",
    vendorId,
    details: { priority },
  });
  return { ok: true as const, vendor: mapVendor(rows[0]) };
}

export async function setSuperAdminVendorAcceptingOrders(request: Request, vendorId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const acceptingOrders = body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>).acceptingOrders
    : null;
  if (typeof acceptingOrders !== "boolean") {
    return { ok: false as const, status: 400, error: "Specify acceptingOrders true or false." };
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "update native_vendors set accepting_orders=$2,updated_at=now() " +
    "where id=$1 returning id,name,phone,status,service_pincodes,accepting_orders,opens_at,closes_at," +
    "shop_latitude,shop_longitude,coalesce(shop_address,'') as shop_address,coalesce(priority,100) as priority",
    [vendorId, acceptingOrders],
  );
  if (!rows[0]) return { ok: false as const, status: 404, error: "Vendor not found." };
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: acceptingOrders ? "vendor_orders_enabled" : "vendor_orders_emergency_paused",
    vendorId,
    details: { acceptingOrders },
  });
  return { ok: true as const, vendor: mapVendor(rows[0]) };
}

export async function getSuperAdminCoverage(request: Request) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const [vendorRows, zoneRows, requestRows, auditRows, invRows] = await Promise.all([
    sql.query<Row>(
      `select v.id,v.name,v.phone,v.status,v.service_pincodes,v.accepting_orders,v.opens_at,v.closes_at,
              v.shop_latitude,v.shop_longitude,coalesce(v.shop_address,'') as shop_address,
              coalesce(v.priority,100) as priority,v.created_at,
              (select count(*)::int from native_orders o where o.vendor_id=v.id and o.status in ('placed','accepted','preparing','out_for_delivery')) as active_orders
         from native_vendors v
        order by coalesce(v.priority,100) asc, v.name asc`,
    ),
    sql.query<Row>(
      `select z.id,z.vendor_id,z.name,z.center_latitude,z.center_longitude,z.radius_meters,
              z.enabled,z.admin_approved,z.created_at,z.updated_at,
              v.name as vendor_name,v.status as vendor_status,v.accepting_orders,coalesce(v.priority,100) as vendor_priority
         from native_vendor_delivery_zones z
         join native_vendors v on v.id=z.vendor_id
        order by coalesce(v.priority,100) asc, z.created_at desc`,
    ),
    sql.query<Row>(
      `select r.id,r.vendor_id,v.name as vendor_name,r.zone_id,r.request_type,r.name,
              r.center_latitude,r.center_longitude,r.radius_meters,r.proposed_enabled,
              r.note,r.status,r.admin_note,r.created_at,r.reviewed_at
         from native_vendor_coverage_requests r
         join native_vendors v on v.id=r.vendor_id
        order by case when r.status='pending' then 0 else 1 end asc, r.created_at desc
        limit 100`,
    ),
    sql.query<Row>(
      `select a.id,a.actor_type,a.actor_id,a.action,a.vendor_id,a.zone_id,a.request_id,a.details,a.created_at,
              v.name as vendor_name
         from native_coverage_audit_logs a
         left join native_vendors v on v.id=a.vendor_id
        order by a.created_at desc
        limit 100`,
    ),
    sql.query<Row>(
      "select vendor_id,product_key,stock_units,low_stock_at,available from native_vendor_inventory order by product_key",
    ),
  ]);

  const inventoryByVendor = new Map<string, Array<{ productKey: string; stockUnits: number; lowStockAt: number; available: boolean }>>();
  for (const row of invRows) {
    const vid = String(row.vendor_id);
    const list = inventoryByVendor.get(vid) ?? [];
    list.push({
      productKey: String(row.product_key),
      stockUnits: Number(row.stock_units ?? 0),
      lowStockAt: Number(row.low_stock_at ?? 0),
      available: Boolean(row.available),
    });
    inventoryByVendor.set(vid, list);
  }

  return {
    ok: true as const,
    vendors: vendorRows.map((row) => ({
      ...mapVendor(row),
      activeOrders: Number(row.active_orders ?? 0),
      createdAt: new Date(String(row.created_at)).getTime(),
      inventory: inventoryByVendor.get(String(row.id)) ?? [],
    })),
    zones: zoneRows.map((row) => ({
      id: String(row.id),
      vendorId: String(row.vendor_id),
      vendorName: String(row.vendor_name),
      vendorStatus: String(row.vendor_status),
      vendorAcceptingOrders: Boolean(row.accepting_orders),
      vendorPriority: Number(row.vendor_priority ?? 100),
      name: String(row.name),
      centerLatitude: Number(row.center_latitude),
      centerLongitude: Number(row.center_longitude),
      radiusMeters: Number(row.radius_meters),
      enabled: Boolean(row.enabled),
      adminApproved: Boolean(row.admin_approved),
      createdAt: new Date(String(row.created_at)).getTime(),
      updatedAt: new Date(String(row.updated_at)).getTime(),
    })),
    requests: requestRows.map((r) => ({
      id: String(r.id),
      vendorId: String(r.vendor_id),
      vendorName: String(r.vendor_name),
      zoneId: r.zone_id ? String(r.zone_id) : null,
      requestType: String(r.request_type),
      name: String(r.name),
      centerLatitude: Number(r.center_latitude),
      centerLongitude: Number(r.center_longitude),
      radiusMeters: Number(r.radius_meters),
      proposedEnabled: Boolean(r.proposed_enabled),
      note: String(r.note ?? ""),
      status: String(r.status),
      adminNote: String(r.admin_note ?? ""),
      createdAt: new Date(String(r.created_at)).getTime(),
      reviewedAt: r.reviewed_at ? new Date(String(r.reviewed_at)).getTime() : null,
    })),
    auditLogs: auditRows.map((a) => ({
      id: String(a.id),
      actorType: String(a.actor_type),
      actorId: String(a.actor_id),
      action: String(a.action),
      vendorId: a.vendor_id ? String(a.vendor_id) : null,
      vendorName: a.vendor_name ? String(a.vendor_name) : null,
      zoneId: a.zone_id ? String(a.zone_id) : null,
      requestId: a.request_id ? String(a.request_id) : null,
      details: a.details ?? {},
      createdAt: new Date(String(a.created_at)).getTime(),
    })),
  };
}

export async function createSuperAdminZone(request: Request, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid delivery zone payload." };
  }
  const value = body as Record<string, unknown>;
  const vendorId = typeof value.vendorId === "string" ? value.vendorId.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim().slice(0, 80) : "";
  const coords = validateCoordinates(Number(value.centerLatitude), Number(value.centerLongitude));
  const radiusMeters = Math.round(Number(value.radiusMeters));
  const enabled = value.enabled !== false;
  const adminApproved = value.adminApproved !== false;
  if (!vendorId || !name || !coords || !Number.isInteger(radiusMeters) || radiusMeters < 100 || radiusMeters > 50000) {
    return { ok: false as const, status: 400, error: "Choose a vendor, zone name, valid map coordinates, and radius between 100m and 50km." };
  }
  const sql = await getSql();
  const vendorRows = await sql.query<Row>("select id, name, status, accepting_orders, priority from native_vendors where id=$1 limit 1", [vendorId]);
  if (!vendorRows[0]) return { ok: false as const, status: 404, error: "Vendor not found." };
  const zoneId = "DZ-" + randomUUID().slice(0, 12);
  const rows = await sql.query<Row>(
    `insert into native_vendor_delivery_zones
      (id, vendor_id, name, center_latitude, center_longitude, radius_meters, enabled, admin_approved)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     returning id,vendor_id,name,center_latitude,center_longitude,radius_meters,enabled,admin_approved,created_at,updated_at`,
    [zoneId, vendorId, name, coords.latitude, coords.longitude, radiusMeters, enabled, adminApproved],
  );
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: "zone_created",
    vendorId,
    zoneId,
    details: { name, centerLatitude: coords.latitude, centerLongitude: coords.longitude, radiusMeters, enabled, adminApproved },
  });
  const z = rows[0];
  return {
    ok: true as const,
    zone: {
      id: String(z.id),
      vendorId: String(z.vendor_id),
      vendorName: String(vendorRows[0].name),
      vendorStatus: String(vendorRows[0].status),
      vendorAcceptingOrders: Boolean(vendorRows[0].accepting_orders),
      vendorPriority: Number(vendorRows[0].priority ?? 100),
      name: String(z.name),
      centerLatitude: Number(z.center_latitude),
      centerLongitude: Number(z.center_longitude),
      radiusMeters: Number(z.radius_meters),
      enabled: Boolean(z.enabled),
      adminApproved: Boolean(z.admin_approved),
      createdAt: new Date(String(z.created_at)).getTime(),
      updatedAt: new Date(String(z.updated_at)).getTime(),
    },
  };
}

export async function updateSuperAdminZone(request: Request, zoneId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid zone update." };
  }
  const sql = await getSql();
  const existingRows = await sql.query<Row>(
    "select id,vendor_id,name,center_latitude,center_longitude,radius_meters,enabled,admin_approved from native_vendor_delivery_zones where id=$1 limit 1",
    [zoneId],
  );
  const existing = existingRows[0];
  if (!existing) return { ok: false as const, status: 404, error: "Delivery zone not found." };

  const value = body as Record<string, unknown>;
  const name = typeof value.name === "string" && value.name.trim()
    ? value.name.trim().slice(0, 80)
    : String(existing.name);
  const coords = validateCoordinates(
    value.centerLatitude !== undefined ? Number(value.centerLatitude) : Number(existing.center_latitude),
    value.centerLongitude !== undefined ? Number(value.center_longitude) : Number(existing.center_longitude),
  );
  const radiusMeters = value.radiusMeters !== undefined
    ? Math.round(Number(value.radiusMeters))
    : Number(existing.radius_meters);
  const enabled = typeof value.enabled === "boolean" ? value.enabled : Boolean(existing.enabled);
  const adminApproved = typeof value.adminApproved === "boolean" ? value.adminApproved : Boolean(existing.admin_approved);
  if (!coords || !Number.isInteger(radiusMeters) || radiusMeters < 100 || radiusMeters > 50000) {
    return { ok: false as const, status: 400, error: "Enter valid coordinates and radius between 100m and 50km." };
  }

  const rows = await sql.query<Row>(
    `update native_vendor_delivery_zones
        set name=$2, center_latitude=$3, center_longitude=$4, radius_meters=$5,
            enabled=$6, admin_approved=$7, updated_at=now()
      where id=$1
      returning id,vendor_id,name,center_latitude,center_longitude,radius_meters,enabled,admin_approved,created_at,updated_at`,
    [zoneId, name, coords.latitude, coords.longitude, radiusMeters, enabled, adminApproved],
  );
  const z = rows[0];
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: enabled === false && Boolean(existing.enabled) ? "zone_disabled" : "zone_updated",
    vendorId: String(z.vendor_id),
    zoneId,
    details: { name, centerLatitude: coords.latitude, centerLongitude: coords.longitude, radiusMeters, enabled, adminApproved },
  });
  return {
    ok: true as const,
    zone: {
      id: String(z.id),
      vendorId: String(z.vendor_id),
      name: String(z.name),
      centerLatitude: Number(z.center_latitude),
      centerLongitude: Number(z.center_longitude),
      radiusMeters: Number(z.radius_meters),
      enabled: Boolean(z.enabled),
      adminApproved: Boolean(z.admin_approved),
      createdAt: new Date(String(z.created_at)).getTime(),
      updatedAt: new Date(String(z.updated_at)).getTime(),
    },
  };
}

export async function deleteSuperAdminZone(request: Request, zoneId: string) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "delete from native_vendor_delivery_zones where id=$1 returning id, vendor_id, name",
    [zoneId],
  );
  if (!rows[0]) return { ok: false as const, status: 404, error: "Delivery zone not found." };
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: "zone_deleted",
    vendorId: String(rows[0].vendor_id),
    details: { deletedZoneId: zoneId, name: String(rows[0].name) },
  });
  return { ok: true as const, deletedZoneId: zoneId };
}

export async function reviewSuperAdminCoverageRequest(request: Request, requestId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid review request." };
  }
  const value = body as Record<string, unknown>;
  const decision = String(value.decision ?? "");
  const adminNote = typeof value.adminNote === "string" ? value.adminNote.trim().slice(0, 240) : "";
  if (decision !== "approved" && decision !== "rejected") {
    return { ok: false as const, status: 400, error: "Decision must be approved or rejected." };
  }
  const sql = await getSql();
  const reqRows = await sql.query<Row>(
    "select * from native_vendor_coverage_requests where id=$1 limit 1",
    [requestId],
  );
  const reqRow = reqRows[0];
  if (!reqRow) return { ok: false as const, status: 404, error: "Coverage request not found." };
  if (String(reqRow.status) !== "pending") {
    return { ok: false as const, status: 409, error: "This coverage request has already been reviewed." };
  }

  let appliedZoneId: string | null = reqRow.zone_id ? String(reqRow.zone_id) : null;
  if (decision === "approved") {
    const reqType = String(reqRow.request_type);
    if (reqType === "create") {
      const newZoneId = "DZ-" + randomUUID().slice(0, 12);
      await sql.query(
        `insert into native_vendor_delivery_zones
          (id, vendor_id, name, center_latitude, center_longitude, radius_meters, enabled, admin_approved)
         values ($1,$2,$3,$4,$5,$6,$7,true)`,
        [
          newZoneId,
          String(reqRow.vendor_id),
          String(reqRow.name),
          Number(reqRow.center_latitude),
          Number(reqRow.center_longitude),
          Number(reqRow.radius_meters),
          Boolean(reqRow.proposed_enabled),
        ],
      );
      appliedZoneId = newZoneId;
    } else if (appliedZoneId) {
      await sql.query(
        `update native_vendor_delivery_zones
            set name=$2, center_latitude=$3, center_longitude=$4, radius_meters=$5,
                enabled=$6, admin_approved=true, updated_at=now()
          where id=$1 and vendor_id=$7`,
        [
          appliedZoneId,
          String(reqRow.name),
          Number(reqRow.center_latitude),
          Number(reqRow.center_longitude),
          Number(reqRow.radius_meters),
          Boolean(reqRow.proposed_enabled),
          String(reqRow.vendor_id),
        ],
      );
    }
  }

  await sql.query(
    `update native_vendor_coverage_requests
        set status=$2, admin_note=$3, zone_id=coalesce($4, zone_id), reviewed_at=now()
      where id=$1`,
    [requestId, decision, adminNote, appliedZoneId],
  );
  await writeCoverageAuditLog(sql, {
    actorType: "superadmin",
    actorId: "superadmin",
    action: `coverage_request_${decision}`,
    vendorId: String(reqRow.vendor_id),
    zoneId: appliedZoneId,
    requestId,
    details: { requestType: reqRow.request_type, name: reqRow.name, radiusMeters: reqRow.radius_meters, adminNote },
  });
  return { ok: true as const, requestId, status: decision, zoneId: appliedZoneId };
}

export async function checkSuperAdminCoverage(request: Request, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const value = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const coords = validateCoordinates(Number(value.latitude), Number(value.longitude));
  if (!coords) {
    return { ok: false as const, status: 400, error: "Provide valid latitude and longitude coordinates." };
  }
  const quantitiesObj = value.quantities && typeof value.quantities === "object" && !Array.isArray(value.quantities)
    ? (value.quantities as Record<string, unknown>)
    : undefined;
  const sql = await getSql();
  const result = await evaluateDeliveryEligibility(sql, {
    latitude: coords.latitude,
    longitude: coords.longitude,
    quantities: quantitiesObj
      ? {
          egg: Number(quantitiesObj.egg ?? 0),
          water: Number(quantitiesObj.water ?? 0),
          milk: Number(quantitiesObj.milk ?? 0),
          curd: Number(quantitiesObj.curd ?? 0),
        }
      : undefined,
    requireInventory: Boolean(quantitiesObj),
  });
  return { ok: true as const, ...result };
}

export async function assignSuperAdminOrder(request: Request, orderId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const vendorId = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).vendorId : null;
  if (typeof vendorId !== "string" || !vendorId.trim()) return { ok: false as const, status: 400, error: "Choose a vendor." };
  const sql = await getSql();
  const vendors = await sql.query<Row>("select id,name,phone from native_vendors where id=$1 and status='approved' limit 1", [vendorId]);
  if (!vendors[0]) return { ok: false as const, status: 404, error: "Approved vendor not found." };
  const current = await sql.query<Row>("select status,vendor_id,payment_method,payment_status,latitude,longitude,quantity,water_can_quantity,milk_quantity,curd_quantity,additional_items from native_orders where id=$1 limit 1", [orderId]);
  const order=current[0];
  if (!order) return {ok:false as const,status:404,error:"Order not found."};
  if (order.payment_method==="razorpay" && order.payment_status!=="paid") return {ok:false as const,status:409,error:"Unpaid orders cannot be assigned."};
  if (order.status!=="placed") return {ok:false as const,status:409,error:"Only new, unassigned orders can be assigned."};
  if (order.vendor_id === vendorId) return {ok:true as const,orderId,vendorId,vendorName:String(vendors[0].name)};
  if (order.vendor_id) return {ok:false as const,status:409,error:"The currently assigned vendor must decline before reassignment."};
  const quantities: Record<string,number> = {egg:Number(order.quantity??0),water:Number(order.water_can_quantity??0),milk:Number(order.milk_quantity??0),curd:Number(order.curd_quantity??0)};
  for (const item of (Array.isArray(order.additional_items)?order.additional_items:[]) as {productKey:string;quantity:number}[]) quantities[item.productKey]=(quantities[item.productKey]??0)+Number(item.quantity);
  const eligibility=await evaluateDeliveryEligibility(sql,{latitude:Number(order.latitude),longitude:Number(order.longitude),quantities,requireInventory:true});
  const zone=eligibility.candidates.find(candidate=>candidate.vendorId===vendorId&&candidate.eligible);
  if (!zone) return {ok:false as const,status:409,error:"This vendor is not currently eligible for the customer's address and quantities."};
  const lines=Object.entries(quantities).filter(([,qty])=>qty>0).map(([product_key,qty])=>({product_key,qty}));
  const updated=await sql.query<Row>(`with requested as (select * from jsonb_to_recordset($5::jsonb) as x(product_key text,qty integer)),
    locked as (
      select i.product_key,r.qty from native_vendor_inventory i join requested r on r.product_key=i.product_key
      where i.vendor_id=$2 and i.available=true and i.stock_units>=r.qty
        and exists(select 1 from native_product_catalog p where p.product_key=i.product_key and p.enabled=true)
      order by i.product_key for update of i
    ), assigned as (
      update native_orders set vendor_id=$2,partner_shop=$3,partner_name=$3,partner_phone=$4,
        delivery_zone_id=$6,delivery_distance_meters=$7,updated_at=now(),status_changed_at=now()
      where id=$1 and vendor_id is null and status='placed' and (select count(*) from locked)=(select count(*) from requested)
      returning id
    ), deducted as (
      update native_vendor_inventory i set stock_units=i.stock_units-l.qty,updated_at=now()
      from locked l where i.vendor_id=$2 and i.product_key=l.product_key and exists(select 1 from assigned) returning i.product_key
    ) select id from assigned`,[orderId,vendorId,String(vendors[0].name),String(vendors[0].phone),JSON.stringify(lines),zone.zoneId,zone.distanceMeters]);
  if (!updated[0]) return {ok:false as const,status:409,error:"Order or stock changed. Refresh and try again."};
  await sql.query(
    "insert into native_order_events(id,order_id,from_status,to_status,note,actor) values($1,$2,$3,$3,$4,'superadmin')",
    [randomUUID(), orderId, String(current[0].status), "Assigned to " + String(vendors[0].name)],
  );
  return { ok: true as const, orderId, vendorId, vendorName: String(vendors[0].name) };
}

export async function getSuperAdminDashboard(request: Request) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const [orders, vendors, customers, complaints] = await Promise.all([
    sql.query<Row>(
      "select count(*)::int as total, " +
      "count(*) filter (where status in ('placed','accepted','preparing','out_for_delivery') and (payment_method<>'razorpay' or payment_status='paid'))::int as open, " +
      "count(*) filter (where status='delivered')::int as delivered, " +
      "coalesce(sum(total_paise) filter (where status='delivered'),0)::bigint as delivered_value, " +
      "count(*) filter (where created_at >= date_trunc('day', now()))::int as today " +
      "from native_orders",
    ),
    sql.query<Row>(
      "select count(*)::int as total, " +
      "count(*) filter (where status='pending')::int as pending, " +
      "count(*) filter (where status='approved')::int as approved, " +
      "count(*) filter (where status='suspended')::int as suspended " +
      "from native_vendors",
    ),
    sql.query<Row>("select count(*)::int as total from native_customers"),
    sql.query<Row>(
      "select count(*) filter (where status in ('open','in_progress'))::int as open " +
      "from native_complaints",
    ),
  ]);
  const o = orders[0] ?? {};
  const v = vendors[0] ?? {};
  return {
    ok: true as const,
    stats: {
      orders: {
        total: Number(o.total ?? 0), open: Number(o.open ?? 0), delivered: Number(o.delivered ?? 0),
        deliveredValuePaise: Number(o.delivered_value ?? 0), today: Number(o.today ?? 0),
      },
      vendors: {
        total: Number(v.total ?? 0), pending: Number(v.pending ?? 0),
        approved: Number(v.approved ?? 0), suspended: Number(v.suspended ?? 0),
      },
      customers: Number(customers[0]?.total ?? 0),
      openComplaints: Number(complaints[0]?.open ?? 0),
    },
  };
}

export async function listSuperAdminOrders(request: Request) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select o.id,o.customer_name,o.customer_phone,o.quantity,o.unit_price_paise,o.water_can_quantity," +
    "o.milk_quantity,o.curd_quantity,o.milk_unit_price_paise,o.curd_unit_price_paise,o.bottle_deposit_paise,o.additional_items," +
    "o.total_paise,o.payment_method,o.payment_status,o.status,o.partner_shop,o.partner_name,o.partner_phone," +
    "o.address_label,o.address_line,o.city,o.pincode,o.latitude,o.longitude,o.created_at,o.status_changed_at,o.vendor_id," +
    "v.name as assigned_vendor_name, exists(select 1 from native_order_events e where e.order_id=o.id and e.note like 'Vendor declined:%') as ever_declined " +
    "from native_orders o left join native_vendors v on v.id=o.vendor_id " +
    "order by o.created_at desc limit 300",
  );
  return {
    ok: true as const,
    orders: rows.map((row) => ({
      id: String(row.id), customerName: String(row.customer_name), phone: String(row.customer_phone),
      eggQuantity: Number(row.quantity ?? 0), eggUnitPricePaise: Number(row.unit_price_paise ?? 0),
      waterCanQuantity: Number(row.water_can_quantity ?? 0), milkQuantity: Number(row.milk_quantity ?? 0),
      curdQuantity: Number(row.curd_quantity ?? 0), milkUnitPricePaise: Number(row.milk_unit_price_paise ?? 0),
      curdUnitPricePaise: Number(row.curd_unit_price_paise ?? 0), bottleDepositPaise: Number(row.bottle_deposit_paise ?? 0),
      additionalItems: Array.isArray(row.additional_items) ? row.additional_items : (typeof row.additional_items === "string" ? JSON.parse(row.additional_items) : []),
      totalPaise: Number(row.total_paise ?? 0), paymentMethod: String(row.payment_method ?? ""),
      paymentStatus: String(row.payment_status ?? "pending"), status: row.status === "placed" && row.payment_method === "razorpay" && row.payment_status !== "paid" ? "awaiting_payment" : row.status === "placed" && !row.vendor_id && row.ever_declined ? "declined" : String(row.status ?? ""),
      everDeclined: Boolean(row.ever_declined),
      partnerShop: String(row.partner_shop ?? ""), partnerName: String(row.partner_name ?? ""),
      partnerPhone: String(row.partner_phone ?? ""), addressLabel: String(row.address_label ?? "Home"),
      deliveryAddress: [row.address_line, row.city, row.pincode].filter(Boolean).map(String).join(", "),
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      createdAt: new Date(String(row.created_at)).getTime(),
      statusChangedAt: new Date(String(row.status_changed_at)).getTime(),
      vendorId: row.vendor_id ? String(row.vendor_id) : null,
      vendorName: row.assigned_vendor_name ? String(row.assigned_vendor_name) : "",
    })),
  };
}

export async function listSuperAdminComplaints(request: Request) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select id,customer_name,customer_phone,message,status,created_at,updated_at " +
    "from native_complaints order by created_at desc limit 250",
  );
  return {
    ok: true as const,
    complaints: rows.map((row) => ({
      id: String(row.id), customerName: String(row.customer_name), phone: String(row.customer_phone),
      message: String(row.message), status: String(row.status),
      createdAt: new Date(String(row.created_at)).getTime(),
      updatedAt: new Date(String(row.updated_at)).getTime(),
    })),
  };
}

export async function updateSuperAdminComplaintStatus(request: Request, complaintId: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const status = body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>).status : null;
  if (!["open", "in_progress", "resolved", "closed"].includes(String(status))) {
    return { ok: false as const, status: 400, error: "Unsupported support ticket status." };
  }
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "update native_complaints set status=$2,updated_at=now() where id=$1 " +
    "returning id,customer_name,customer_phone,message,status,created_at,updated_at",
    [complaintId, status],
  );
  if (!rows[0]) return { ok: false as const, status: 404, error: "Support ticket not found." };
  const row = rows[0];
  return {
    ok: true as const,
    complaint: {
      id: String(row.id), customerName: String(row.customer_name), phone: String(row.customer_phone),
      message: String(row.message), status: String(row.status),
      createdAt: new Date(String(row.created_at)).getTime(),
      updatedAt: new Date(String(row.updated_at)).getTime(),
    },
  };
}

export async function listSuperAdminInventory(request: Request) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select i.vendor_id,v.name as vendor_name,v.status as vendor_status,i.product_key," +
    "i.stock_units,i.low_stock_at,i.available,i.updated_at " +
    "from native_vendor_inventory i join native_vendors v on v.id=i.vendor_id " +
    "order by v.name asc,i.product_key asc",
  );
  return {
    ok: true as const,
    inventory: rows.map((row) => ({
      vendorId: String(row.vendor_id), vendorName: String(row.vendor_name),
      vendorStatus: String(row.vendor_status), productKey: String(row.product_key),
      stockUnits: Number(row.stock_units), lowStockAt: Number(row.low_stock_at),
      available: Boolean(row.available), updatedAt: new Date(String(row.updated_at)).getTime(),
    })),
  };
}

export async function updateSuperAdminInventory(request: Request, vendorId: string, productKey: string, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const key = productKey.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) return { ok: false as const, status: 400, error: "Unsupported inventory product." };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false as const, status: 400, error: "Invalid inventory update." };
  const value = body as Record<string, unknown>;
  const stock = Number(value.stockUnits);
  const low = Number(value.lowStockAt);
  if (!Number.isInteger(stock) || stock < 0 || stock > 100000 ||
      !Number.isInteger(low) || low < 0 || low > 100000 || typeof value.available !== "boolean") {
    return { ok: false as const, status: 400, error: "Enter valid stock, low-stock threshold and availability." };
  }
  const sql = await getSql();
  const vendor = await sql.query<Row>("select id from native_vendors where id=$1 limit 1", [vendorId]);
  if (!vendor[0]) return { ok: false as const, status: 404, error: "Vendor not found." };
  const product = await sql.query<Row>("select product_key,enabled from native_product_catalog where product_key=$1 limit 1", [key]);
  if (!product[0]) return { ok: false as const, status: 404, error: "Product does not exist in the customer catalogue." };
  if (value.available === true && product[0].enabled !== true) {
    return { ok: false as const, status: 409, error: "This product is disabled in the customer catalogue. Enable it before making stock available." };
  }
  await sql.query(
    "insert into native_vendor_inventory(vendor_id,product_key,stock_units,low_stock_at,available,updated_at) " +
    "values($1,$2,$3,$4,$5,now()) on conflict(vendor_id,product_key) do update set " +
    "stock_units=excluded.stock_units,low_stock_at=excluded.low_stock_at,available=excluded.available,updated_at=now()",
    [vendorId, key, stock, low, value.available],
  );
  return { ok: true as const, vendorId, productKey: key, stockUnits: stock, lowStockAt: low, available: value.available };
}

export async function getSuperAdminCatalog(request: Request) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select product_key,product_name,icon_emoji,unit_price_paise,pack_label,enabled,sort_order,max_per_order,updated_at from native_product_catalog order by sort_order asc,product_name asc",
  );
  return {
    ok: true as const,
    catalog: rows.map((row) => ({
      productKey: String(row.product_key),
      productName: String(row.product_name || row.product_key),
      iconEmoji: String(row.icon_emoji || "📦"),
      unitPricePaise: Number(row.unit_price_paise),
      packLabel: String(row.pack_label),
      enabled: Boolean(row.enabled),
      sortOrder: Number(row.sort_order ?? 100),
      maxPerOrder: Number(row.max_per_order ?? 60),
      updatedAt: new Date(String(row.updated_at)).getTime(),
    })),
  };
}

export async function updateSuperAdminCatalog(request: Request, body: unknown) {
  requirePersistentDatabase();
  if (!(await isSuperAdminRequest(request))) return { ok: false as const, status: 401, error: "Super Admin authorization failed." };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false as const, status: 400, error: "Invalid catalogue update." };
  }
  const value = body as Record<string, unknown>;
  const items = Array.isArray(value.products) ? value.products : null;
  if (!items || items.length < 1 || items.length > 100) {
    return { ok: false as const, status: 400, error: "Add at least one product and keep the catalogue under 100 items." };
  }
  const sql = await getSql();
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false as const, status: 400, error: "Invalid product entry." };
    }
    const item = raw as Record<string, unknown>;
    const key = typeof item.productKey === "string" ? item.productKey.trim().toLowerCase() : "";
    const name = typeof item.productName === "string" ? item.productName.trim().slice(0, 60) : "";
    const icon = typeof item.iconEmoji === "string" ? item.iconEmoji.trim().slice(0, 12) : "📦";
    const price = Number(item.unitPricePaise);
    const label = typeof item.packLabel === "string" ? item.packLabel.trim().slice(0, 60) : "";
    const enabled = item.enabled === true;
    const sortOrder = Number.isInteger(item.sortOrder) ? Number(item.sortOrder) : 100;
    const maxPerOrder = Number.isInteger(item.maxPerOrder) ? Number(item.maxPerOrder) : 60;
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(key) || seen.has(key)) {
      return { ok: false as const, status: 400, error: "Product ID must be unique and use lowercase letters, numbers or underscores." };
    }
    seen.add(key);
    if (!name || !icon || !Number.isInteger(price) || price < 0 || price > 100000000 ||
        sortOrder < 0 || sortOrder > 10000 || maxPerOrder < 1 || maxPerOrder > 500 ||
        (enabled && (price < 1 || !label))) {
      return { ok: false as const, status: 400, error: `Check the name, icon, unit, price and order limit for ${key || "this product"}.` };
    }
    await sql.query(
      `insert into native_product_catalog
        (product_key,product_name,icon_emoji,unit_price_paise,pack_label,enabled,sort_order,max_per_order,updated_at)
       values($1,$2,$3,$4,$5,$6,$7,$8,now())
       on conflict(product_key) do update set
        product_name=excluded.product_name,icon_emoji=excluded.icon_emoji,
        unit_price_paise=excluded.unit_price_paise,pack_label=excluded.pack_label,
        enabled=excluded.enabled,sort_order=excluded.sort_order,max_per_order=excluded.max_per_order,updated_at=now()`,
      [key, name, icon, price, label, enabled, sortOrder, maxPerOrder],
    );
    await sql.query(
      `insert into native_vendor_inventory(vendor_id,product_key,stock_units,low_stock_at,available)
       select id,$1,0,10,false from native_vendors
       on conflict(vendor_id,product_key) do nothing`,
      [key],
    );
  }
  return await getSuperAdminCatalog(request);
}
