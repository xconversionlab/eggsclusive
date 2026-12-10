-- Dynamic product catalogue with emoji/icon support and extensible vendor inventory.
ALTER TABLE native_product_catalog
  DROP CONSTRAINT IF EXISTS native_product_catalog_product_key_check;

ALTER TABLE native_product_catalog
  ADD COLUMN IF NOT EXISTS product_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS icon_emoji text NOT NULL DEFAULT '📦',
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS max_per_order integer NOT NULL DEFAULT 60;

ALTER TABLE native_product_catalog
  ADD CONSTRAINT native_product_catalog_product_key_check
  CHECK (product_key ~ '^[a-z][a-z0-9_]{1,39}$');

ALTER TABLE native_product_catalog
  ADD CONSTRAINT native_product_catalog_sort_order_check CHECK (sort_order BETWEEN 0 AND 10000),
  ADD CONSTRAINT native_product_catalog_max_per_order_check CHECK (max_per_order BETWEEN 1 AND 500);

ALTER TABLE native_vendor_inventory
  DROP CONSTRAINT IF EXISTS native_vendor_inventory_product_key_check;

ALTER TABLE native_vendor_inventory
  ADD CONSTRAINT native_vendor_inventory_product_key_check
  CHECK (product_key ~ '^[a-z][a-z0-9_]{1,39}$');

ALTER TABLE native_orders
  ADD COLUMN IF NOT EXISTS additional_items jsonb NOT NULL DEFAULT '[]'::jsonb;

INSERT INTO native_product_catalog
  (product_key, product_name, icon_emoji, unit_price_paise, pack_label, enabled, sort_order, max_per_order, updated_at)
VALUES
  ('egg', 'Fresh Eggs', '🥚', 700, 'per egg', true, 10, 360, now()),
  ('water', '20L Water Can', '💧', 3000, '20-litre can', true, 20, 30, now())
ON CONFLICT (product_key) DO UPDATE SET
  product_name = CASE WHEN native_product_catalog.product_name = '' THEN excluded.product_name ELSE native_product_catalog.product_name END,
  icon_emoji = CASE WHEN native_product_catalog.icon_emoji = '📦' THEN excluded.icon_emoji ELSE native_product_catalog.icon_emoji END,
  unit_price_paise = CASE WHEN native_product_catalog.unit_price_paise = 0 THEN excluded.unit_price_paise ELSE native_product_catalog.unit_price_paise END,
  pack_label = CASE WHEN native_product_catalog.pack_label = '' THEN excluded.pack_label ELSE native_product_catalog.pack_label END,
  updated_at = now();

UPDATE native_product_catalog
SET product_name = CASE product_key WHEN 'milk' THEN 'Milk' WHEN 'curd' THEN 'Curd' ELSE product_name END,
    icon_emoji = CASE product_key WHEN 'milk' THEN '🥛' WHEN 'curd' THEN '🥣' ELSE icon_emoji END,
    sort_order = CASE product_key WHEN 'milk' THEN 30 WHEN 'curd' THEN 40 ELSE sort_order END
WHERE product_key IN ('milk','curd');

-- Every vendor gets an inventory row for each existing catalogue item. New items
-- are also provisioned by the Super Admin product-save API.
INSERT INTO native_vendor_inventory(vendor_id, product_key, stock_units, low_stock_at, available)
SELECT v.id, p.product_key, 0, 10, false
FROM native_vendors v CROSS JOIN native_product_catalog p
ON CONFLICT (vendor_id, product_key) DO NOTHING;

