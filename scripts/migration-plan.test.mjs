import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isMigrationFile, migrationName, pendingMigrations } from "./migration-plan.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0001_customer_phone_auth.sql"), "0001_customer_phone_auth.sql");
  assert.equal(migrationName("migrations/0005_native_phone_auth_orders.sql"), "0005_native_phone_auth_orders.sql");
  assert.equal(migrationName("0010_native_minimum_egg_quantity.sql"), "0010_native_minimum_egg_quantity.sql");
});

test("a file already applied from another directory does not re-apply", () => {
  assert.deepEqual(
    pendingMigrations(["/migrations/0001_customer_phone_auth.sql"], ["0001_customer_phone_auth.sql"]),
    [],
  );
});

test("pending migrations are returned in name order", () => {
  assert.deepEqual(
    pendingMigrations(
      ["/migrations/0003_c.sql", "/migrations/0001_a.sql", "/migrations/0002_b.sql"],
      ["0001_a.sql"],
    ),
    [
      { name: "0002_b.sql", path: "/migrations/0002_b.sql" },
      { name: "0003_c.sql", path: "/migrations/0003_c.sql" },
    ],
  );
});

test("non-.sql entries are dropped", () => {
  assert.equal(isMigrationFile("README.md"), false);
  assert.deepEqual(pendingMigrations(["auth", "README.md"], []), []);
});

test("repository migrations directory contains ordered Spencer's SQL migrations", () => {
  const migrationsDir = join(projectRoot, "migrations");
  const pending = pendingMigrations(readdirSync(migrationsDir), []);
  assert.deepEqual(
    pending.map((m) => m.name),
    [
      "0001_customer_phone_auth.sql",
      "0005_native_phone_auth_orders.sql",
      "0006_native_eggsclusive_customer_features.sql",
      "0007_native_egg_primary_water_can_addon.sql",
      "0008_native_milk_curd_catalog.sql",
      "0009_native_vendor_platform.sql",
      "0010_native_minimum_egg_quantity.sql",
      "0011_native_razorpay_webhooks.sql",
      "0012_map_delivery_zones.sql",
      "0013_dynamic_product_catalog.sql",
    "0014_superadmin_credentials.sql",
    "0015_prepaid_checkout_uniqueness.sql",
    ],
  );
});
