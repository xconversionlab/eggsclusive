-- Additive schema support for upcoming verified Razorpay live payments & webhook idempotency.
-- Online payments remain disabled until live order creation, signature verification, and webhook verification pass.

ALTER TABLE native_orders
  ADD COLUMN IF NOT EXISTS razorpay_order_id text,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id text,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz;

CREATE INDEX IF NOT EXISTS native_orders_razorpay_order_idx
  ON native_orders(razorpay_order_id)
  WHERE razorpay_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS native_payment_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  razorpay_order_id text,
  razorpay_payment_id text,
  order_id text REFERENCES native_orders(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS native_payment_webhook_events_order_idx
  ON native_payment_webhook_events(order_id, processed_at DESC);
