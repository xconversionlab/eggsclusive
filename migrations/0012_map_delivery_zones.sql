-- Map-based delivery zone management, vendor coordinates, coverage proposals, and audit trail.
-- Safe and idempotent on both fresh databases and the existing Supabase production schema.

CREATE TABLE IF NOT EXISTS native_vendor_delivery_zones (
  id text PRIMARY KEY,
  vendor_id text NOT NULL REFERENCES native_vendors(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'Primary Delivery Zone',
  center_latitude double precision NOT NULL CHECK (center_latitude >= -90 AND center_latitude <= 90),
  center_longitude double precision NOT NULL CHECK (center_longitude >= -180 AND center_longitude <= 180),
  radius_meters integer NOT NULL CHECK (radius_meters > 0 AND radius_meters <= 100000),
  enabled boolean NOT NULL DEFAULT true,
  admin_approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS native_vendor_delivery_zones_vendor_idx
  ON native_vendor_delivery_zones(vendor_id);

CREATE INDEX IF NOT EXISTS native_vendor_delivery_zones_active_idx
  ON native_vendor_delivery_zones(enabled, admin_approved);

ALTER TABLE native_vendor_delivery_zones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON native_vendor_delivery_zones FROM PUBLIC;

ALTER TABLE native_vendors
  ADD COLUMN IF NOT EXISTS shop_latitude double precision,
  ADD COLUMN IF NOT EXISTS shop_longitude double precision,
  ADD COLUMN IF NOT EXISTS shop_address text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 100;

ALTER TABLE native_vendors DROP CONSTRAINT IF EXISTS native_vendors_shop_latitude_check;
ALTER TABLE native_vendors
  ADD CONSTRAINT native_vendors_shop_latitude_check
  CHECK (shop_latitude IS NULL OR (shop_latitude >= -90 AND shop_latitude <= 90));

ALTER TABLE native_vendors DROP CONSTRAINT IF EXISTS native_vendors_shop_longitude_check;
ALTER TABLE native_vendors
  ADD CONSTRAINT native_vendors_shop_longitude_check
  CHECK (shop_longitude IS NULL OR (shop_longitude >= -180 AND shop_longitude <= 180));

ALTER TABLE native_vendors DROP CONSTRAINT IF EXISTS native_vendors_priority_check;
ALTER TABLE native_vendors
  ADD CONSTRAINT native_vendors_priority_check
  CHECK (priority >= 1 AND priority <= 10000);

ALTER TABLE native_customer_addresses
  ADD COLUMN IF NOT EXISTS delivery_instructions text NOT NULL DEFAULT '';

ALTER TABLE native_orders
  ADD COLUMN IF NOT EXISTS delivery_instructions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS delivery_zone_id text REFERENCES native_vendor_delivery_zones(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_distance_meters integer;

CREATE TABLE IF NOT EXISTS native_vendor_coverage_requests (
  id text PRIMARY KEY,
  vendor_id text NOT NULL REFERENCES native_vendors(id) ON DELETE CASCADE,
  zone_id text REFERENCES native_vendor_delivery_zones(id) ON DELETE SET NULL,
  request_type text NOT NULL CHECK (request_type IN ('create', 'update', 'toggle')),
  name text NOT NULL,
  center_latitude double precision NOT NULL CHECK (center_latitude >= -90 AND center_latitude <= 90),
  center_longitude double precision NOT NULL CHECK (center_longitude >= -180 AND center_longitude <= 180),
  radius_meters integer NOT NULL CHECK (radius_meters > 0 AND radius_meters <= 100000),
  proposed_enabled boolean NOT NULL DEFAULT true,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);

CREATE INDEX IF NOT EXISTS native_vendor_coverage_requests_status_idx
  ON native_vendor_coverage_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS native_vendor_coverage_requests_vendor_idx
  ON native_vendor_coverage_requests(vendor_id, created_at DESC);

ALTER TABLE native_vendor_coverage_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON native_vendor_coverage_requests FROM PUBLIC;

CREATE TABLE IF NOT EXISTS native_coverage_audit_logs (
  id text PRIMARY KEY,
  actor_type text NOT NULL CHECK (actor_type IN ('superadmin', 'vendor', 'system')),
  actor_id text NOT NULL,
  action text NOT NULL,
  vendor_id text REFERENCES native_vendors(id) ON DELETE SET NULL,
  zone_id text REFERENCES native_vendor_delivery_zones(id) ON DELETE SET NULL,
  request_id text REFERENCES native_vendor_coverage_requests(id) ON DELETE SET NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS native_coverage_audit_logs_created_idx
  ON native_coverage_audit_logs(created_at DESC);

ALTER TABLE native_coverage_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON native_coverage_audit_logs FROM PUBLIC;
