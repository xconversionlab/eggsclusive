import { createHmac, timingSafeEqual } from "node:crypto";
import { dbSource, getSql } from "./db";
import { getReservedRazorpayConfig } from "./config.server";
import { evaluateDeliveryEligibility } from "./delivery-eligibility.server";
import { authenticateNativeRequest } from "./native-api.server";
import { startPrepaidLink, syncPrepaidWebhook } from "./prepaid.server";

/** Live configuration gate; checkout independently validates the key and webhook secret. */
export const RAZORPAY_PAYMENTS_ENABLED = Boolean(getReservedRazorpayConfig()?.keyId.startsWith("rzp_live_") && getReservedRazorpayConfig()?.webhookSecret);

function requirePersistentDatabase() {
  if (dbSource !== "neon") {
    throw new Error("persistent_database_not_configured");
  }
}

function safeHexEqual(left: string, right: string): boolean {
  const normalizedLeft = left.trim().toLowerCase();
  const normalizedRight = right.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(normalizedLeft) || normalizedLeft.length !== normalizedRight.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(normalizedLeft, "utf8"), Buffer.from(normalizedRight, "utf8"));
}

export function verifyRazorpayPaymentSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  keySecret?: string;
}): boolean {
  const secret = params.keySecret ?? getReservedRazorpayConfig()?.keySecret;
  if (!secret || !params.razorpayOrderId || !params.razorpayPaymentId || !params.razorpaySignature) {
    return false;
  }
  const expected = createHmac("sha256", secret)
    .update(`${params.razorpayOrderId}|${params.razorpayPaymentId}`)
    .digest("hex");
  return safeHexEqual(expected, params.razorpaySignature);
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret?: string,
): boolean {
  const secret = webhookSecret ?? getReservedRazorpayConfig()?.webhookSecret;
  if (!secret || !rawBody || !signatureHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeHexEqual(expected, signatureHeader);
}

export async function recordIdempotentWebhookEvent(
  sql: Awaited<ReturnType<typeof getSql>>,
  params: {
    eventId: string;
    eventType: string;
    razorpayOrderId?: string | null;
    razorpayPaymentId?: string | null;
    orderId?: string | null;
    payload?: unknown;
  },
): Promise<boolean> {
  const inserted = await sql.query<{ event_id: string }>(
    `insert into native_payment_webhook_events
      (event_id, event_type, razorpay_order_id, razorpay_payment_id, order_id, payload)
     values ($1, $2, $3, $4, $5, $6::jsonb)
     on conflict (event_id) do nothing
     returning event_id`,
    [
      params.eventId,
      params.eventType,
      params.razorpayOrderId ?? null,
      params.razorpayPaymentId ?? null,
      params.orderId ?? null,
      JSON.stringify(params.payload ?? {}),
    ],
  );
  return Boolean(inserted[0]);
}

export async function verifyOrderEligibilityBeforePayment(
  sql: Awaited<ReturnType<typeof getSql>>,
  orderId: string,
  customerId: string,
) {
  const rows = await sql.query<{
    id: string;
    total_paise: number;
    payment_status: string;
    status: string;
    razorpay_order_id: string | null;
    latitude: number | null;
    longitude: number | null;
    quantity: number;
    water_can_quantity: number;
    milk_quantity: number;
    curd_quantity: number;
  }>(
    `select id, total_paise, payment_status, status, razorpay_order_id,
            latitude, longitude, quantity, water_can_quantity, milk_quantity, curd_quantity
       from native_orders
      where id = $1 and customer_id = $2
      limit 1`,
    [orderId, customerId],
  );
  const order = rows[0];
  if (!order) {
    return { ok: false as const, status: 404, error: "Order not found." };
  }
  if (order.payment_status === "paid") {
    return { ok: false as const, status: 409, error: "Order is already paid." };
  }
  if (order.status === "cancelled" || order.status === "delivered") {
    return { ok: false as const, status: 409, error: "Order cannot accept online payment in its current status." };
  }
  const eligibility = await evaluateDeliveryEligibility(sql, {
    latitude: order.latitude === null ? null : Number(order.latitude),
    longitude: order.longitude === null ? null : Number(order.longitude),
    requireInventory: false,
  });
  if (!eligibility.deliverable) {
    return {
      ok: false as const,
      status: 409,
      error: eligibility.customerMessage,
    };
  }
  return { ok: true as const, order };
}

export async function createRazorpayOrderForCustomer(request: Request, body: unknown) {
  requirePersistentDatabase();
  const customer=await authenticateNativeRequest(request);
  if (!customer) return {ok:false as const,status:401,error:"Please log in again."};
  const orderId=body && typeof body==="object" && "orderId" in body && typeof body.orderId==="string" ? body.orderId : "";
  if (!orderId) return {ok:false as const,status:400,error:"Missing order ID."};
  return startPrepaidLink(await getSql(),customer.id,orderId);
}

export async function verifyRazorpayPaymentForCustomer(request: Request, body: unknown) {
  return createRazorpayOrderForCustomer(request,body);
}

export async function processRazorpayWebhook(request: Request, rawBody: string) {
  requirePersistentDatabase();
  const config = getReservedRazorpayConfig();
  if (!config?.webhookSecret) {
    return { ok: false as const, status: 503, error: "Razorpay webhook secret is not configured." };
  }
  const signature = request.headers.get("x-razorpay-signature");
  if (!verifyRazorpayWebhookSignature(rawBody, signature, config.webhookSecret)) {
    return { ok: false as const, status: 401, error: "Invalid Razorpay webhook signature." };
  }

  let event: {
    event?: string;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; amount?: number; status?: string } };
      order?: { entity?: { id?: string; receipt?: string; amount_paid?: number } };
      payment_link?: { entity?: { id?: string; reference_id?: string } };
    };
  };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return { ok: false as const, status: 400, error: "Invalid webhook JSON." };
  }

  const eventId =
    request.headers.get("x-razorpay-event-id")?.trim() ||
    createHmac("sha256", config.webhookSecret).update(rawBody).digest("hex");
  const eventType = String(event.event ?? "unknown");
  const paymentEntity = event.payload?.payment?.entity;
  const orderEntity = event.payload?.order?.entity;
  const razorpayOrderId = paymentEntity?.order_id ?? orderEntity?.id ?? null;
  const razorpayPaymentId = paymentEntity?.id ?? null;

  const sql = await getSql();
  const paymentLink=event.payload?.payment_link?.entity;
  if (eventType.startsWith("payment_link.") && paymentLink?.id && paymentLink.reference_id) {
    // Reconcile via authenticated provider API before recording success, so failed events can retry.
    await syncPrepaidWebhook(sql, paymentLink.reference_id, paymentLink.id);
  }
  const isNewEvent = await recordIdempotentWebhookEvent(sql, {
    eventId,
    eventType,
    razorpayOrderId,
    razorpayPaymentId,
    payload: event,
  });
  if (!isNewEvent) {
    return { ok: true as const, deduplicated: true };
  }

  if ((eventType === "payment.captured" || eventType === "order.paid") && razorpayOrderId) {
    const amount = Number(paymentEntity?.amount ?? orderEntity?.amount_paid ?? 0);
    await sql.query(
      `update native_orders
          set payment_method = 'razorpay',
              payment_status = 'paid',
              razorpay_payment_id = coalesce($2, razorpay_payment_id),
              paid_at = coalesce(paid_at, now()),
              updated_at = now()
        where razorpay_order_id = $1
          and total_paise = $3
          and status <> 'cancelled'`,
      [razorpayOrderId, razorpayPaymentId, amount],
    );
  }
  return { ok: true as const, deduplicated: false };
}
