import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isMigrationFile, migrationName, pendingMigrations } from "./migration-plan.mjs";
import { projectRoot } from "./with-app-env.mjs";

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0002_todos.sql"), "0002_todos.sql");
  assert.equal(migrationName("migrations/archive/0001_auth.sql"), "0001_auth.sql");
  assert.equal(migrationName("0001_auth.sql"), "0001_auth.sql");
});

test("a file already applied from another directory does not re-apply", () => {
  assert.deepEqual(pendingMigrations(["/migrations/0002_todos.sql"], ["0002_todos.sql"]), []);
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
  assert.equal(isMigrationFile("archive"), false);
  assert.deepEqual(pendingMigrations(["archive", "README.md"], []), []);
});

test("the live application schema is shipped as root SQL migrations", () => {
  const migrationsDir = join(projectRoot(), "migrations");
  const rootFiles = readdirSync(migrationsDir).filter(isMigrationFile).sort();
  const pending = pendingMigrations(readdirSync(migrationsDir), []);
  assert.ok(rootFiles.includes("0001_customer_phone_auth.sql"));
  assert.ok(rootFiles.includes("0005_native_phone_auth_orders.sql"));
  assert.ok(rootFiles.includes("0012_native_orders_allow_non_egg_items.sql"));
  assert.deepEqual(pending.map((entry) => entry.name), rootFiles);
  assert.deepEqual(pending.map((entry) => entry.path), rootFiles);
});
