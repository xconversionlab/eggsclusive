import { getReservedRazorpayConfig } from "./config.server";
import type { Sql } from "./db";
import { isFullyPaidLink } from "./order-rules";

type Pending = { id: string; customer_id: string; total_paise: number; created_at: string; razorpay_order_id: string | null; payment_status: string; status: string };
type Link = { id?: string; reference_id?: string; status?: string; currency?: string; amount?: number; amount_paid?: number; short_url?: string; payments?: { payment_id?: string }[] };
const HOLD_MINUTES = 40;

async function gateway<T = Link>(path: string, body?: object): Promise<T> {
  const config = getReservedRazorpayConfig();
  if (!config?.keyId.startsWith("rzp_live_") || !config.webhookSecret) throw new Error("Prepaid gateway is not configured.");
  const response = await fetch("https://api.razorpay.com/v1" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Basic " + Buffer.from(config.keyId + ":" + config.keySecret).toString("base64"), "Content-Type": "application/json", Accept: "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Razorpay is temporarily unavailable. Retry from Orders.");
  return await response.json() as T;
}

async function releaseUnpaid(sql: Sql, id: string, reference: string | null) {
  // One conditional statement cancels the hold and restores stock exactly once.
  await sql.query(`with released as (
    update native_orders set status='cancelled', updated_at=now(), status_changed_at=now()
    where id=$1 and payment_method='razorpay' and payment_status='pending' and status='placed'
    and razorpay_order_id is not distinct from $2
    returning vendor_id, quantity, water_can_quantity, milk_quantity, curd_quantity, additional_items
  ), lines as (
    select vendor_id, 'egg' as product_key, quantity as qty from released
    union all select vendor_id,'water',water_can_quantity from released
    union all select vendor_id,'milk',milk_quantity from released
    union all select vendor_id,'curd',curd_quantity from released
    union all select r.vendor_id, j->>'productKey', (j->>'quantity')::integer
      from released r cross join lateral jsonb_array_elements(coalesce(r.additional_items,'[]'::jsonb)) j
  ), totals as (
    select vendor_id,product_key,sum(qty)::integer as qty from lines where qty>0 group by vendor_id,product_key
  )
  update native_vendor_inventory i set stock_units=i.stock_units+t.qty, updated_at=now()
  from totals t where i.vendor_id=t.vendor_id and i.product_key=t.product_key`, [id, reference]);
}

async function reconcileLink(sql: Sql, order: Pending, link: Link) {
  if (link.id !== order.razorpay_order_id || link.reference_id !== order.id ||
      link.currency !== "INR" || Number(link.amount) !== Number(order.total_paise)) throw new Error("Payment reference mismatch.");
  if (isFullyPaidLink(link, order)) {
    await sql.query(`update native_orders set payment_status='paid', razorpay_payment_id=coalesce($3,razorpay_payment_id),
      paid_at=coalesce(paid_at,now()), updated_at=now() where id=$1 and razorpay_order_id=$2
      and payment_method='razorpay' and payment_status='pending' and status='placed'`,
      [order.id, link.id, link.payments?.[0]?.payment_id ?? null]);
  } else if (["expired", "cancelled"].includes(String(link.status)) && Number(link.amount_paid) === 0) {
    await releaseUnpaid(sql, order.id, order.razorpay_order_id);
  }
}

const pendingSelect = "select id,customer_id,total_paise,created_at,razorpay_order_id,payment_status,status from native_orders";

export async function reconcilePendingPrepaid(sql: Sql, ownerId: string, scope: "customer" | "vendor" = "customer") {
  const ownerColumn = scope === "vendor" ? "vendor_id" : "customer_id";
  const rows = await sql.query<Pending>(pendingSelect + ` where payment_method='razorpay' and payment_status='pending' and status='placed' and (${ownerColumn}=$1 or created_at<now()-interval '45 minutes') order by (${ownerColumn}=$1) desc, created_at asc limit 8`, [ownerId]);
  await Promise.allSettled(rows.map(async order => {
    if (order.razorpay_order_id?.startsWith("plink_")) {
      await reconcileLink(sql, order, await gateway("/payment_links/" + encodeURIComponent(order.razorpay_order_id)));
    } else if (!order.razorpay_order_id && Date.now() - new Date(order.created_at).getTime() > HOLD_MINUTES * 60000 + 300000) {
      await releaseUnpaid(sql, order.id, null);
    }
  }));
}

export async function startPrepaidLink(sql: Sql, customerId: string, orderId: string) {
  const [order] = await sql.query<Pending>(pendingSelect + " where id=$1 and customer_id=$2 and payment_method='razorpay'", [orderId, customerId]);
  if (!order) return { ok:false as const,status:404,error:"Checkout not found." };
  if (order.payment_status === "paid") return { ok:true as const, paymentStatus:"paid" };
  if (order.status !== "placed") return { ok:false as const,status:409,error:"Checkout expired. Place a new order." };
  try {
    let link: Link;
    if (order.razorpay_order_id?.startsWith("plink_")) {
      link = await gateway("/payment_links/" + encodeURIComponent(order.razorpay_order_id));
      await reconcileLink(sql, order, link);
      if (isFullyPaidLink(link, order)) return { ok:true as const,paymentStatus:"paid" };
    } else {
      if (order.razorpay_order_id) return { ok:false as const,status:409,error:"This checkout uses an older payment reference. Contact support." };
      const expiry = Math.floor(new Date(order.created_at).getTime()/1000) + HOLD_MINUTES*60;
      if (expiry - Date.now()/1000 < 900) return { ok:false as const,status:409,error:"Payment window expired. Wait for the stock hold to clear, then place a new order." };
      const payload = {
        amount:Number(order.total_paise),currency:"INR",accept_partial:false,expire_by:expiry,
        reference_id:order.id,description:"Spencers Enterprises order " + order.id,
        notify:{sms:false,email:false},reminder_enable:false,
      };
      try { link = await gateway("/payment_links", payload); } catch {
        const found = await gateway<{payment_links?: Link[]}>("/payment_links?reference_id=" + encodeURIComponent(order.id));
        const existing = found.payment_links?.find(item=>item.reference_id===order.id);
        if (!existing) throw new Error("Payment link unavailable.");
        link=existing;
      }
      if (!link.id?.startsWith("plink_") || link.reference_id !== order.id || link.currency !== "INR" || Number(link.amount) !== Number(order.total_paise)) throw new Error("Payment reference mismatch.");
      // Store the provider's opaque reference (plink_ distinguishes a Payment Link from order_).
      const updated = await sql.query<{id:string}>("update native_orders set razorpay_order_id=$2,updated_at=now() where id=$1 and razorpay_order_id is null and payment_status='pending' and status='placed' returning id", [order.id,link.id]);
      if (!updated[0]) return {ok:false as const,status:409,error:"Payment checkout changed. Retry from Orders."};
      await reconcileLink(sql, {...order,razorpay_order_id:link.id}, link);
      if (isFullyPaidLink(link,order)) return {ok:true as const,paymentStatus:"paid"};
    }
    if (link.status !== "created" || !link.short_url || !/^https:\/\/(rzp\.io|razorpay\.com|rzp\.in)\//.test(link.short_url)) return {ok:false as const,status:409,error:"Payment link is unavailable or expired. Refresh Orders."};
    return {ok:true as const,paymentStatus:"pending",paymentUrl:link.short_url};
  } catch {
    return {ok:false as const,status:502,error:"Unable to initialize Razorpay. Your order is unpaid; retry from Orders."};
  }
}

export async function syncPrepaidWebhook(sql: Sql, reference: string, linkId: string) {
  const [order] = await sql.query<Pending>(pendingSelect + " where id=$1 and razorpay_order_id=$2 and payment_method='razorpay'", [reference,linkId]);
  if (!order) return;
  if (order.payment_status === "pending" && order.status === "placed") await reconcileLink(sql,order,await gateway("/payment_links/" + encodeURIComponent(linkId)));
}
