-- Keep the 10-egg minimum when eggs are ordered, while allowing water/dairy-only orders.
-- Zero is the stored egg quantity for an order with no egg line.
ALTER TABLE "native_orders"
  DROP CONSTRAINT IF EXISTS "native_orders_minimum_egg_quantity_check";

ALTER TABLE "native_orders"
  ADD CONSTRAINT "native_orders_minimum_egg_quantity_check"
  CHECK ("quantity" = 0 OR "quantity" >= 10) NOT VALID;
