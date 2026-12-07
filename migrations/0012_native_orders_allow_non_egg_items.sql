-- Allow a water/dairy-only native order to store zero eggs.
-- The original 0005 CHECK (quantity > 0) still blocked such orders; this
-- replaces it while retaining the 10-egg minimum whenever eggs are present.
ALTER TABLE "native_orders"
  DROP CONSTRAINT IF EXISTS "native_orders_quantity_check";

ALTER TABLE "native_orders"
  DROP CONSTRAINT IF EXISTS "native_orders_minimum_egg_quantity_check";

ALTER TABLE "native_orders"
  ADD CONSTRAINT "native_orders_minimum_egg_quantity_check"
  CHECK ("quantity" = 0 OR "quantity" BETWEEN 10 AND 360) NOT VALID;
