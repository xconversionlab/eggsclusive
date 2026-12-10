-- Razorpay Standard Checkout: persist provider order/payment references and webhook idempotency.
ALTER TABLE native_orders
  ADD COLUMN IF NOT EXISTS razorpay_order_id text,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id text,
  ADD COLUMN IF NOT EXISTS razorpay_refund_id text,
  ADD COLUMN IF NOT EXISTS payment_verified_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS native_orders_razorpay_order_id_uidx
  ON native_orders(razorpay_order_id)
  WHERE razorpay_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS razorpay_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
