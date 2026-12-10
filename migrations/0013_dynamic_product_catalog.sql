-- Additive migration: existing native clients retain their legacy product fields.
ALTER TABLE native_product_catalog DROP CONSTRAINT IF EXISTS native_product_catalog_product_key_check;
ALTER TABLE native_product_catalog
  ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'Dairy',
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS minimum_quantity integer NOT NULL DEFAULT 1 CHECK (minimum_quantity >= 1),
  ADD COLUMN IF NOT EXISTS maximum_quantity integer NOT NULL DEFAULT 60 CHECK (maximum_quantity >= 1);
UPDATE native_product_catalog SET display_name = CASE product_key WHEN 'milk' THEN 'Milk' WHEN 'curd' THEN 'Curd' ELSE product_key END WHERE display_name = '';
CREATE TABLE IF NOT EXISTS native_dynamic_order_lines (
  order_id text NOT NULL,
  product_key text NOT NULL,
  display_name text NOT NULL,
  pack_label text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_paise integer NOT NULL CHECK (unit_price_paise >= 0),
  PRIMARY KEY (order_id, product_key)
);
-- Order-line snapshots preserve historical names and prices after catalogue edits.
