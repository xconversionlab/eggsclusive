import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createServer, type ViteDevServer } from "vite";

let vite: ViteDevServer;
let configMod: typeof import("../config.server.ts");
let dbMod: typeof import("../db.ts");
let otpMod: typeof import("../customer-otp.server.ts");
let nativeMod: typeof import("../native-api.server.ts");
let vendorMod: typeof import("../vendor-api.server.ts");
let razorpayMod: typeof import("../razorpay.server.ts");
let eligibilityMod: typeof import("../delivery-eligibility.server.ts");
let geoMod: typeof import("../geo.server.ts");

const ENV_KEYS = [
  "NODE_ENV",
  "VERCEL",
  "DATABASE_URL",
  "NATIVE_AUTH_SECRET",
  "NATIVE_OPS_API_KEY",
  "NATIVE_SUPERADMIN_API_KEY",
  "SMS_PROVIDER",
  "DIOTP_API_KEY",
  "TWOFACTOR_API_KEY",
  "TWOFACTOR_STATUS_TEMPLATE_ID",
  "RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
] as const;

const savedEnv: Record<string, string | undefined> = {};

function setEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>) {
  for (const key of ENV_KEYS) {
    if (!(key in overrides)) continue;
    const value = overrides[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

before(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  vite = await createServer({
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
    logLevel: "silent",
  });
  configMod = (await vite.ssrLoadModule("/src/lib/config.server.ts")) as typeof configMod;
  dbMod = (await vite.ssrLoadModule("/src/lib/db.ts")) as typeof dbMod;
  otpMod = (await vite.ssrLoadModule("/src/lib/customer-otp.server.ts")) as typeof otpMod;
  nativeMod = (await vite.ssrLoadModule("/src/lib/native-api.server.ts")) as typeof nativeMod;
  vendorMod = (await vite.ssrLoadModule("/src/lib/vendor-api.server.ts")) as typeof vendorMod;
  razorpayMod = (await vite.ssrLoadModule("/src/lib/razorpay.server.ts")) as typeof razorpayMod;
  eligibilityMod = (await vite.ssrLoadModule("/src/lib/delivery-eligibility.server.ts")) as typeof eligibilityMod;
  geoMod = (await vite.ssrLoadModule("/src/lib/geo.server.ts")) as typeof geoMod;
  await dbMod.ensureDbReady();
});

after(async () => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  if (vite) await vite.close();
});

test("config.server validates DiOTP secrets without leaking credential contents", () => {
  const testSecret = "super-secret-auth-key-with-at-least-32-chars";
  const testDiotpKey = "diotp_live_api_key_never_leak";
  const testTwoFactorKey = "twofactor_status_key_never_leak";
  const testStatusTemplate = "TMPL_ORDER_STATUS_01";
  const testOpsKey = "ops_key_should_never_leak";
  const testSuperAdminKey = "superadmin_key_should_never_leak";
  const testRazorpaySecret = "rzp_secret_should_never_leak";

  setEnv({
    NATIVE_AUTH_SECRET: "short",
    NATIVE_OPS_API_KEY: undefined,
    NATIVE_SUPERADMIN_API_KEY: undefined,
    SMS_PROVIDER: "twilio-verify",
    DIOTP_API_KEY: undefined,
    TWOFACTOR_API_KEY: undefined,
    TWOFACTOR_STATUS_TEMPLATE_ID: undefined,
    RAZORPAY_KEY_ID: undefined,
    RAZORPAY_KEY_SECRET: undefined,
    RAZORPAY_WEBHOOK_SECRET: undefined,
  });

  const incomplete = configMod.getConfigHealth();
  assert.equal(incomplete.authSecretConfigured, false);
  assert.equal(incomplete.opsAuthConfigured, false);
  assert.equal(incomplete.superAdminAuthConfigured, false);
  assert.equal(incomplete.smsProvider, "invalid");
  assert.equal(incomplete.otpConfigured, false);
  assert.equal(incomplete.orderStatusSmsConfigured, false);
  assert.equal(incomplete.razorpayConfigured, false);
  assert.equal(incomplete.onlinePaymentsEnabled, false);
  assert.ok(incomplete.warnings.length >= 5);

  setEnv({
    NATIVE_AUTH_SECRET: testSecret,
    NATIVE_OPS_API_KEY: testOpsKey,
    NATIVE_SUPERADMIN_API_KEY: testSuperAdminKey,
    SMS_PROVIDER: "diotp",
    DIOTP_API_KEY: testDiotpKey,
    TWOFACTOR_API_KEY: undefined,
    TWOFACTOR_STATUS_TEMPLATE_ID: undefined,
    RAZORPAY_KEY_ID: "rzp_test_placeholder",
    RAZORPAY_KEY_SECRET: testRazorpaySecret,
    RAZORPAY_WEBHOOK_SECRET: "rzp_whsec_never_leak",
  });

  const otpOnlyReady = configMod.getConfigHealth();
  assert.equal(otpOnlyReady.authSecretConfigured, true);
  assert.equal(otpOnlyReady.opsAuthConfigured, true);
  assert.equal(otpOnlyReady.superAdminAuthConfigured, true);
  assert.equal(otpOnlyReady.smsProvider, "diotp");
  assert.equal(otpOnlyReady.otpConfigured, true);
  assert.equal(otpOnlyReady.orderStatusSmsConfigured, false);

  setEnv({
    TWOFACTOR_API_KEY: testTwoFactorKey,
    TWOFACTOR_STATUS_TEMPLATE_ID: testStatusTemplate,
  });
  const fullReady = configMod.getConfigHealth();
  assert.equal(fullReady.orderStatusSmsConfigured, true);
  assert.equal(fullReady.razorpayConfigured, true);
  assert.equal(fullReady.razorpayWebhookConfigured, true);
  assert.equal(fullReady.onlinePaymentsEnabled, false);

  const serialized = JSON.stringify(fullReady);
  for (const secretValue of [
    testSecret,
    testDiotpKey,
    testTwoFactorKey,
    testOpsKey,
    testSuperAdminKey,
    testRazorpaySecret,
    "rzp_whsec_never_leak",
  ]) {
    assert.equal(serialized.includes(secretValue), false, `Health payload leaked ${secretValue}`);
  }
});

test("database migrations apply cleanly and enforce minimum 10-egg, vendor, and Razorpay schemas", async () => {
  const sql = await dbMod.getSql();
  const migrations = await sql<{ name: string }>`select name from _migrations order by name`;
  const names = migrations.map((row) => row.name);
  assert.ok(names.includes("0001_customer_phone_auth.sql"));
  assert.ok(names.includes("0005_native_phone_auth_orders.sql"));
  assert.ok(names.includes("0006_native_eggsclusive_customer_features.sql"));
  assert.ok(names.includes("0007_native_egg_primary_water_can_addon.sql"));
  assert.ok(names.includes("0008_native_milk_curd_catalog.sql"));
  assert.ok(names.includes("0009_native_vendor_platform.sql"));
  assert.ok(names.includes("0010_native_minimum_egg_quantity.sql"));
  assert.ok(names.includes("0011_native_razorpay_webhooks.sql"));
  assert.ok(names.includes("0012_map_delivery_zones.sql"));

  const catalog = await sql<{
    product_key: string; product_name: string; icon_emoji: string;
    unit_price_paise: number; enabled: boolean; sort_order: number; max_per_order: number;
  }>`
    select product_key, product_name, icon_emoji, unit_price_paise, enabled, sort_order, max_per_order
      from native_product_catalog order by product_key
  `;
  assert.deepEqual(
    catalog.map((item) => item.product_key),
    ["curd", "egg", "milk", "water"],
  );
  const egg = catalog.find((item) => item.product_key === "egg");
  const water = catalog.find((item) => item.product_key === "water");
  assert.equal(egg?.product_name, "Fresh Eggs");
  assert.equal(egg?.icon_emoji, "🥚");
  assert.equal(egg?.unit_price_paise, 700);
  assert.equal(water?.product_name, "20L Water Can");
  assert.equal(water?.icon_emoji, "💧");
  assert.equal(water?.unit_price_paise, 3000);
  assert.ok(catalog.every((item) => item.sort_order >= 0 && item.max_per_order >= 1));
});

test("vendor registration stays pending, initializes disabled stock and rejects duplicate applications", async () => {
  const sql = await dbMod.getSql();
  const phone = "9876543198";
  const application = { name: "Registration regression shop", phone, shopAddress: "10 Test Street, Coimbatore", servicePincodes: ["641001", "641002"], status: "approved", acceptingOrders: true };
  const result = await vendorMod.registerVendorWithSql(sql, application);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("Expected registration to succeed");
  assert.equal(result.status, "pending");
  const rows = await sql.query<{id:string;status:string;accepting_orders:boolean;name:string}>("select id,status,accepting_orders,name from native_vendors where phone=$1", ["+91"+phone]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "pending");
  assert.equal(rows[0].accepting_orders, false);
  const inventory = await sql.query<{stock_units:number;available:boolean}>("select stock_units,available from native_vendor_inventory where vendor_id=$1", [rows[0].id]);
  const catalog = await sql.query("select product_key from native_product_catalog");
  assert.equal(inventory.length, catalog.length);
  assert.ok(inventory.every(item => item.stock_units === 0 && !item.available));
  const duplicate = await vendorMod.registerVendorWithSql(sql, {...application, name:"Untrusted replacement"});
  assert.equal(duplicate.ok, false);
  const unchanged = await sql.query<{name:string}>("select name from native_vendors where id=$1", [rows[0].id]);
  assert.equal(unchanged[0].name, application.name);
  const invalid = await vendorMod.registerVendorWithSql(sql, {...application, phone:"12345"});
  assert.equal(invalid.ok, false);
  await sql.query("delete from native_vendors where id=$1", [rows[0].id]);
});

test("customer phone normalization and fail-closed persistence guard work as expected", async () => {
  assert.equal(otpMod.normalizeIndianPhone("9840123456"), "+919840123456");
  assert.equal(otpMod.normalizeIndianPhone("+91 98401 23456"), "+919840123456");
  assert.equal(otpMod.normalizeIndianPhone("1234567890"), null);
  assert.equal(otpMod.normalizeIndianPhone("98401"), null);

  assert.equal(dbMod.dbSource, "pglite");
  await assert.rejects(
    () => otpMod.requestCustomerOtp("9840123456", "test-client"),
    /persistent_database_not_configured/,
  );
  await assert.rejects(
    () =>
      nativeMod.createNativeOrder(
        new Request("https://example.test/api/native/orders", { method: "POST" }),
        {},
      ),
    /persistent_database_not_configured/,
  );
  await assert.rejects(
    () =>
      vendorMod.listSuperAdminVendors(
        new Request("https://example.test/api/superadmin/vendors"),
      ),
    /persistent_database_not_configured/,
  );
});

test("DiOTP trial restrictions and authentication failures do not create OTP challenges", async () => {
  const sql = await dbMod.getSql();
  setEnv({
    NATIVE_AUTH_SECRET: "spencers-test-secret-key-minimum-32-chars",
    SMS_PROVIDER: "diotp",
    DIOTP_API_KEY: "test_diotp_key_123",
  });
  const phone = "+919840556699";
  const originalFetch = globalThis.fetch;
  try {
    for (const scenario of [
      { code: "trial_restricted", status: 403, message: /registered test number/i },
      { code: "trial_used_up", status: 402, message: /test allowance is exhausted/i },
      { code: "account_suspended", status: 403, message: /temporarily unavailable/i },
      { code: "unauthorized", status: 401, message: /authentication is temporarily unavailable/i },
      { code: "test_limit", status: 429, message: /test limit reached/i },
    ]) {
      globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: scenario.code } }), {
        status: scenario.status, headers: { "content-type": "application/json" },
      })) as typeof fetch;
      const result = await otpMod.requestCustomerOtpWithSql(sql, phone, "trial-error-test");
      assert.equal(result.ok, false);
      if (result.ok) throw new Error("Rejected delivery must not succeed");
      assert.match(result.error, scenario.message);
      assert.equal(result.error.includes("DIOTP_API_KEY"), false);
      const challenges = await sql.query("select id from native_otp_challenges where phone=$1", [phone]);
      assert.equal(challenges.length, 0);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("DiOTP login flow enforces delivery verification, request_id storage, rate limits, expiry, sessions, and Android Bearer auth", async () => {
  const sql = await dbMod.getSql();
  const authSecret = "spencers-test-secret-key-minimum-32-chars";
  setEnv({
    NATIVE_AUTH_SECRET: authSecret,
    SMS_PROVIDER: "diotp",
    DIOTP_API_KEY: "test_diotp_key_123",
  });

  const phone = "+919840556677";
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedAuthHeader = "";
  let capturedIdempotencyKey = "";
  let capturedBody: Record<string, unknown> = {};
  let sendShouldFail = true;
  let verifyCallCount = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedAuthHeader = headers.get("Authorization") ?? "";
    capturedIdempotencyKey = headers.get("Idempotency-Key") ?? "";
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;

    if (capturedUrl.endsWith("/v1/otp/send")) {
      if (sendShouldFail) {
        return new Response(
          JSON.stringify({
            error: {
              code: "insufficient_balance",
              message: "Insufficient balance",
              request_id: "req_failed_001",
            },
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          request_id: "req_diotp_test_001",
          channel: "sms",
          expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (capturedUrl.endsWith("/v1/otp/verify")) {
      verifyCallCount += 1;
      if (capturedBody.request_id === "req_diotp_test_001" && capturedBody.code === "482910") {
        return new Response(
          JSON.stringify({
            request_id: "req_diotp_test_001",
            verified: true,
            verified_at: new Date().toISOString(),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          error: {
            code: "invalid_code",
            message: "Invalid OTP code",
            request_id: String(capturedBody.request_id ?? ""),
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }

    throw new Error(`Unexpected fetch URL: ${capturedUrl}`);
  }) as typeof fetch;

  try {
    // 1. Provider rejection must never report success or store challenge
    const failedSend = await otpMod.requestCustomerOtpWithSql(sql, phone, "client-1");
    assert.equal(failedSend.ok, false);
    if (!failedSend.ok) assert.equal(failedSend.status, 503);
    const emptyChallenges = await sql.query(
      "select id from native_otp_challenges where phone = $1",
      [phone],
    );
    assert.equal(emptyChallenges.length, 0);

    // 2. Successful DiOTP send uses Bearer auth, /v1/otp/send, and stores diotp:<request_id>
    sendShouldFail = false;
    const sent = await otpMod.requestCustomerOtpWithSql(sql, phone, "client-1");
    assert.equal(sent.ok, true);
    assert.equal(capturedUrl, "https://api-diotp.diorbit.com/v1/otp/send");
    assert.equal(capturedAuthHeader, "Bearer test_diotp_key_123");
    assert.ok(capturedIdempotencyKey.length >= 10);
    assert.equal(capturedBody.to, "9840556677");
    assert.equal(capturedBody.country_code, 91);
    assert.equal(capturedBody.channel, "sms");
    assert.equal(capturedBody.purpose, "login");

    const storedRows = await sql.query<{ id: string; otp_hash: string }>(
      "select id, otp_hash from native_otp_challenges where phone = $1 order by created_at desc limit 1",
      [phone],
    );
    assert.equal(storedRows.length, 1);
    assert.equal(storedRows[0].otp_hash, "diotp:req_diotp_test_001");

    // 3. Resend throttling within 60 seconds
    const throttled = await otpMod.requestCustomerOtpWithSql(sql, phone, "client-1");
    assert.equal(throttled.ok, false);
    if (!throttled.ok) assert.equal(throttled.status, 429);

    // 4. Incorrect OTP rejection calls /v1/otp/verify and increments attempts
    const badVerify = await otpMod.verifyCustomerOtpWithSql(sql, phone, "000000", "Ananya Customer");
    assert.equal(badVerify.ok, false);
    if (!badVerify.ok) assert.equal(badVerify.status, 400);
    assert.equal(capturedUrl, "https://api-diotp.diorbit.com/v1/otp/verify");
    assert.equal(capturedAuthHeader, "Bearer test_diotp_key_123");
    assert.equal(capturedBody.request_id, "req_diotp_test_001");
    assert.equal(capturedBody.code, "000000");

    const afterAttempt = await sql.query<{ attempts: number }>(
      "select attempts from native_otp_challenges where id = $1",
      [storedRows[0].id],
    );
    assert.equal(afterAttempt[0]?.attempts, 1);

    // 5. Correct OTP verification creates customer + session token
    const verified = await otpMod.verifyCustomerOtpWithSql(sql, phone, "482910", "Ananya Customer");
    assert.equal(verified.ok, true);
    if (!verified.ok) throw new Error("Expected OTP verification to succeed");
    assert.equal(verified.customer.phone, phone);
    assert.equal(verified.customer.name, "Ananya Customer");
    assert.ok(verified.token.length >= 30);
    assert.equal(verifyCallCount, 2);

    // 6. Duplicate verification with same OTP is blocked locally without hitting provider again
    const replay = await otpMod.verifyCustomerOtpWithSql(sql, phone, "482910", "Ananya Customer");
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.status, 400);
    assert.equal(verifyCallCount, 2);

    // 7. Existing customer session cookie restoration & Android Bearer token login work
    const cookieReq = new Request("https://example.test/api/customer-auth/session", {
      headers: { cookie: `spencers_customer_session=${encodeURIComponent(verified.token)}` },
    });
    const webCustomer = await otpMod.getCustomerSessionWithSql(sql, cookieReq);
    assert.equal(webCustomer?.id, verified.customer.id);

    const androidReq = new Request("https://example.test/api/native/orders", {
      headers: { authorization: `Bearer ${verified.token}` },
    });
    const androidCustomer = await nativeMod.authenticateNativeRequestWithSql(sql, androidReq);
    assert.equal(androidCustomer?.id, verified.customer.id);

    // 8. Session logout revokes session cleanly for both cookie and Bearer token
    await otpMod.revokeCustomerSessionWithSql(sql, cookieReq);
    assert.equal(await otpMod.getCustomerSessionWithSql(sql, cookieReq), null);
    assert.equal(await nativeMod.authenticateNativeRequestWithSql(sql, androidReq), null);

    // 9. Expired OTP rejection happens locally before contacting provider
    const expiredPhone = "+919840556688";
    await sql.query(
      "insert into native_otp_challenges (id, phone, requester_hash, otp_hash, expires_at) values ($1, $2, 'req', $3, now() - interval '1 minute')",
      [randomUUID(), expiredPhone, "diotp:req_diotp_expired_001"],
    );
    const expiredResult = await otpMod.verifyCustomerOtpWithSql(sql, expiredPhone, "654321", "Expired Test");
    assert.equal(expiredResult.ok, false);
    if (!expiredResult.ok) assert.equal(expiredResult.status, 400);
    assert.equal(verifyCallCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("customer orders, minimum 10-egg constraint, water cans, addresses, and conditional order-status SMS work", async () => {
  const sql = await dbMod.getSql();
  const customerId = randomUUID();
  const phone = "+919840112233";
  await sql.query(
    "insert into native_customers (id, phone, name) values ($1, $2, $3)",
    [customerId, phone, "Karthik Test"],
  );

  // Address management (up to 4 saved addresses)
  for (let i = 1; i <= 4; i += 1) {
    await sql.query(
      `insert into native_customer_addresses
        (id, customer_id, label, door, street, area, landmark, city, pincode, is_default)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        randomUUID(),
        customerId,
        `Addr ${i}`,
        `#${i}`,
        "2nd Cross Street",
        "Besant Nagar",
        "Near Beach",
        "Chennai",
        "600090",
        i === 1,
      ],
    );
  }
  const savedAddresses = await sql.query<{ label: string }>(
    "select label from native_customer_addresses where customer_id = $1 order by label",
    [customerId],
  );
  assert.equal(savedAddresses.length, 4);

  // Minimum 10-egg DB check constraint rejects < 10 eggs
  await assert.rejects(
    () =>
      sql.query(
        `insert into native_orders
          (id, customer_id, customer_phone, customer_name, quantity, unit_price_paise, total_paise,
           payment_method, status, partner_shop, partner_name, partner_phone, delivery_otp_encrypted,
           address_label, address_line, city, pincode)
         values ($1,$2,$3,$4,9,700,6300,'cash_on_delivery','placed','','','','enc','Home','Line','Chennai','600090')`,
        [`EG-TEST-LOW-${Date.now()}`, customerId, phone, "Karthik Test"],
      ),
    /native_orders_minimum_egg_quantity_check/,
  );

  // Valid 12 eggs + 2 water cans without empty bottle return (12*700 + 2*3000 + 2*15000 = 44400 paise)
  const orderId = `EG-TEST-OK-${Date.now()}`;
  const eggQty = 12;
  const waterQty = 2;
  const bottleDepositPaise = waterQty * 15000;
  const totalPaise = eggQty * 700 + waterQty * 3000 + bottleDepositPaise;
  await sql.query(
    `insert into native_orders
      (id, customer_id, customer_phone, customer_name, quantity, unit_price_paise, total_paise,
       payment_method, status, partner_shop, partner_name, partner_phone, delivery_otp_encrypted,
       address_label, address_line, city, pincode, water_can_quantity, bottle_deposit_paise,
       empty_bottles_to_return, payment_status)
     values ($1,$2,$3,$4,$5,700,$6,'cash_on_delivery','placed','','','','enc','Home','2nd Cross St','Chennai','600090',$7,$8,false,'pending')`,
    [orderId, customerId, phone, "Karthik Test", eggQty, totalPaise, waterQty, bottleDepositPaise],
  );

  const history = await sql.query<{ id: string; quantity: number; water_can_quantity: number; total_paise: number }>(
    "select id, quantity, water_can_quantity, total_paise from native_orders where customer_id = $1",
    [customerId],
  );
  assert.equal(history.length, 1);
  assert.equal(history[0].quantity, 12);
  assert.equal(history[0].water_can_quantity, 2);
  assert.equal(history[0].total_paise, 44400);

  // Unconfigured order-status template ID must record not_configured
  setEnv({
    SMS_PROVIDER: "diotp",
    DIOTP_API_KEY: "test_diotp_key_123",
    TWOFACTOR_API_KEY: undefined,
    TWOFACTOR_STATUS_TEMPLATE_ID: undefined,
  });
  const unconfiguredResult = await nativeMod.dispatchOrderStatusSms(sql, orderId, phone, "accepted");
  assert.equal(unconfiguredResult, "not_configured");

  // Configured TWOFACTOR_API_KEY + TWOFACTOR_STATUS_TEMPLATE_ID submits via 2Factor transactional SMS endpoint even with DiOTP login OTP
  setEnv({
    TWOFACTOR_API_KEY: "test_2factor_status_key",
    TWOFACTOR_STATUS_TEMPLATE_ID: "TMPL_ORDER_STATUS_01",
  });
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedBody: { to?: string; template_id?: string; var1?: string; var2?: string } = {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as typeof capturedBody;
    return new Response(JSON.stringify({ Status: "Success", Details: "MSG-12345" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const sentResult = await nativeMod.dispatchOrderStatusSms(sql, orderId, phone, "out_for_delivery");
    assert.equal(sentResult, "submitted");
    assert.equal(capturedUrl, "https://2factor.in/API/V1/ADDON_SERVICES/SEND/TSMS");
    assert.equal(capturedBody.to, phone);
    assert.equal(capturedBody.template_id, "TMPL_ORDER_STATUS_01");
    assert.equal(capturedBody.var1, orderId);
    assert.equal(capturedBody.var2, "out for delivery");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("health endpoints, Razorpay verification helpers, and vendor schema behave safely", async () => {
  setEnv({
    NATIVE_AUTH_SECRET: "a-very-secure-secret-that-is-over-32-chars",
    NATIVE_OPS_API_KEY: "ops_secret_must_never_leak",
    NATIVE_SUPERADMIN_API_KEY: "superadmin_secret_must_never_leak",
    SMS_PROVIDER: "diotp",
    DIOTP_API_KEY: "diotp_secret_never_leak",
    TWOFACTOR_API_KEY: undefined,
    TWOFACTOR_STATUS_TEMPLATE_ID: undefined,
  });

  const nativeRoute = (await vite.ssrLoadModule("/src/routes/api/native/$.ts")) as {
    Route: { options: { server: { handlers: { GET: (ctx: { request: Request }) => Promise<Response> } } } };
  };
  const customerAuthRoute = (await vite.ssrLoadModule("/src/routes/api/customer-auth/$.ts")) as {
    Route: { options: { server: { handlers: { GET: (ctx: { request: Request }) => Promise<Response> } } } };
  };

  const nativeHealthRes = await nativeRoute.Route.options.server.handlers.GET({
    request: new Request("https://example.test/api/native/health"),
  });
  assert.equal(nativeHealthRes.status, 200);
  const nativeHealthBody = (await nativeHealthRes.json()) as Record<string, unknown>;
  assert.equal(nativeHealthBody.ok, true);
  assert.equal(nativeHealthBody.smsProvider, "diotp");
  assert.equal(nativeHealthBody.otpConfigured, true);
  assert.equal(nativeHealthBody.orderStatusSmsConfigured, false);
  assert.equal(nativeHealthBody.onlinePaymentsEnabled, false);
  assert.equal(JSON.stringify(nativeHealthBody).includes("diotp_secret_never_leak"), false);
  assert.equal(JSON.stringify(nativeHealthBody).includes("ops_secret_must_never_leak"), false);

  const authHealthRes = await customerAuthRoute.Route.options.server.handlers.GET({
    request: new Request("https://example.test/api/customer-auth/health"),
  });
  assert.equal(authHealthRes.status, 200);
  const authHealthBody = (await authHealthRes.json()) as Record<string, unknown>;
  assert.equal(authHealthBody.ok, true);
  assert.equal(authHealthBody.smsConfigured, true);
  assert.equal(authHealthBody.authSecretConfigured, true);

  // Without live credentials, the prepaid gateway stays unavailable; signatures remain verified.
  assert.equal(razorpayMod.RAZORPAY_PAYMENTS_ENABLED, false);
  setEnv({ RAZORPAY_KEY_ID: "rzp_live_example_not_real", RAZORPAY_KEY_SECRET: "example-not-real", RAZORPAY_WEBHOOK_SECRET: "example-not-real" });
  const enabledHealth = await nativeRoute.Route.options.server.handlers.GET({request:new Request("https://example.test/api/native/health")});
  assert.equal((await enabledHealth.json()).onlinePaymentsEnabled, true);
  setEnv({RAZORPAY_KEY_ID:undefined, RAZORPAY_KEY_SECRET:undefined, RAZORPAY_WEBHOOK_SECRET:undefined});
  const rzpSecret = "rzp_test_key_secret_123456";
  const rzpOrderId = "order_Test123";
  const rzpPaymentId = "pay_Test456";
  const validPaymentSig = createHmac("sha256", rzpSecret).update(`${rzpOrderId}|${rzpPaymentId}`).digest("hex");
  assert.equal(
    razorpayMod.verifyRazorpayPaymentSignature({
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      razorpaySignature: validPaymentSig,
      keySecret: rzpSecret,
    }),
    true,
  );
  assert.equal(
    razorpayMod.verifyRazorpayPaymentSignature({
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      razorpaySignature: "0".repeat(64),
      keySecret: rzpSecret,
    }),
    false,
  );

  const webhookSecret = "rzp_whsec_test_123";
  const rawWebhookBody = JSON.stringify({ event: "payment.captured", payload: {} });
  const validWebhookSig = createHmac("sha256", webhookSecret).update(rawWebhookBody).digest("hex");
  assert.equal(razorpayMod.verifyRazorpayWebhookSignature(rawWebhookBody, validWebhookSig, webhookSecret), true);
  assert.equal(razorpayMod.verifyRazorpayWebhookSignature(rawWebhookBody, "deadbeef", webhookSecret), false);

  const sql = await dbMod.getSql();
  const evtId = `evt_${randomUUID()}`;
  const firstInsert = await razorpayMod.recordIdempotentWebhookEvent(sql, {
    eventId: evtId,
    eventType: "payment.captured",
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
  });
  const duplicateInsert = await razorpayMod.recordIdempotentWebhookEvent(sql, {
    eventId: evtId,
    eventType: "payment.captured",
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
  });
  assert.equal(firstInsert, true);
  assert.equal(duplicateInsert, false);

  // Verify vendor & superadmin schema tables exist and enforce vendor status values
  const vendorId = randomUUID();
  await sql.query(
    `insert into native_vendors (id, name, phone, status, service_pincodes, accepting_orders)
     values ($1, $2, $3, 'approved', $4, true)`,
    [vendorId, "Spencer Vendor Test", "+919840998877", ["600090"]],
  );
  const vendors = await sql.query<{ status: string }>(
    "select status from native_vendors where id = $1",
    [vendorId],
  );
  assert.equal(vendors[0]?.status, "approved");

  await assert.rejects(
    () =>
      sql.query(
        `insert into native_vendors (id, name, phone, status)
         values ($1, 'Invalid Status Vendor', '+919840998866', 'invalid_status')`,
        [randomUUID()],
      ),
  );
});

test("Haversine eligibility, overlapping priority routing, stock/hours/zone exclusions, Razorpay gate, and rate limits behave accurately", async () => {
  const sql = await dbMod.getSql();

  // 1. Coordinate validation & Haversine accuracy (Adyar <-> Besant Nagar ~ 1.6-2.2km)
  assert.equal(eligibilityMod.validateCoordinates(0, 0), null);
  assert.equal(eligibilityMod.validateCoordinates(95, 80), null);
  assert.equal(eligibilityMod.validateCoordinates(NaN, 80.25), null);
  const d = eligibilityMod.haversineDistanceMeters(13.0067, 80.2571, 13.0002, 80.2667);
  assert.ok(d > 1000 && d < 1600, `Unexpected Haversine distance: ${d}`);

  // 2. Setup two overlapping approved vendors + one unapproved/paused zone to test deterministic priority routing
  const vHighId = "VN-TEST-HIGH-" + randomUUID().slice(0, 6);
  const vLowId = "VN-TEST-LOW-" + randomUUID().slice(0, 6);
  const vPausedId = "VN-TEST-PAUSED-" + randomUUID().slice(0, 6);

  for (const [id, name, phone, priority, accepting, opens, closes] of [
    [vHighId, "Priority One Shop", "+919840100001", 5, true, "00:00", "00:00"],
    [vLowId, "Backup Closer Shop", "+919840100002", 50, true, "00:00", "00:00"],
    [vPausedId, "Paused Shop", "+919840100003", 1, false, "00:00", "00:00"],
  ] as const) {
    await sql.query(
      `insert into native_vendors (id, name, phone, status, service_pincodes, accepting_orders, opens_at, closes_at, priority, shop_latitude, shop_longitude)
       values ($1,$2,$3,'approved',$4,$5,$6,$7,$8,13.0067,80.2571)`,
      [id, name, phone, ["600020"], accepting, opens, closes, priority],
    );
    await sql.query(
      `insert into native_vendor_inventory (vendor_id, product_key, stock_units, low_stock_at, available)
       values ($1, 'egg', 100, 10, true)`,
      [id],
    );
  }

  // Zones around Adyar (13.0067, 80.2571)
  const zHighId = "DZ-HIGH-" + randomUUID().slice(0, 6);
  const zLowId = "DZ-LOW-" + randomUUID().slice(0, 6);
  const zPausedId = "DZ-PAUSED-" + randomUUID().slice(0, 6);
  const zUnapprovedId = "DZ-UNAPP-" + randomUUID().slice(0, 6);

  await sql.query(
    `insert into native_vendor_delivery_zones (id, vendor_id, name, center_latitude, center_longitude, radius_meters, enabled, admin_approved)
     values
       ($1, $5, 'Adyar Main 3km', 13.0067, 80.2571, 3000, true, true),
       ($2, $6, 'Adyar Pinpoint 2km', 13.0002, 80.2667, 2500, true, true),
       ($3, $7, 'Paused Vendor Zone', 13.0002, 80.2667, 3000, true, true),
       ($4, $6, 'Unapproved Zone', 13.0827, 80.2707, 4000, true, false)`,
    [zHighId, zLowId, zPausedId, zUnapprovedId, vHighId, vLowId, vPausedId],
  );

  // Customer at (13.0002, 80.2667): closer to vLowId (0m), inside vHighId (1.26km), inside vPausedId (accepting=false)
  // Expect Priority One Shop (priority 5 < 50) to win despite greater distance!
  const overlapRes = await eligibilityMod.evaluateDeliveryEligibility(sql, {
    latitude: 13.0002,
    longitude: 80.2667,
    quantities: { egg: 12 },
  });
  assert.equal(overlapRes.deliverable, true);
  assert.equal(overlapRes.selectedVendor?.id, vHighId);
  assert.equal(overlapRes.selectedVendor?.zoneId, zHighId);

  // When requested egg quantity exceeds vHighId stock (100), fallback automatically to vLowId? Wait: both have 100, let's reduce vHighId to 10!
  await sql.query(
    "update native_vendor_inventory set stock_units = 10 where vendor_id = $1 and product_key = 'egg'",
    [vHighId],
  );
  const fallbackRes = await eligibilityMod.evaluateDeliveryEligibility(sql, {
    latitude: 13.0002,
    longitude: 80.2667,
    quantities: { egg: 30 },
  });
  assert.equal(fallbackRes.deliverable, true);
  assert.equal(fallbackRes.selectedVendor?.id, vLowId);

  // Insufficient stock across ALL vendors -> returns insufficient_stock
  const outOfStockRes = await eligibilityMod.evaluateDeliveryEligibility(sql, {
    latitude: 13.0002,
    longitude: 80.2667,
    quantities: { egg: 250 },
  });
  assert.equal(outOfStockRes.deliverable, false);
  assert.equal(outOfStockRes.reasonCode, "insufficient_stock");

  // Unapproved zone at Egmore (13.0827, 80.2707) -> must fail as outside_service_area
  const unapprovedAreaRes = await eligibilityMod.evaluateDeliveryEligibility(sql, {
    latitude: 13.0827,
    longitude: 80.2707,
    quantities: { egg: 10 },
  });
  assert.equal(unapprovedAreaRes.deliverable, false);
  assert.equal(unapprovedAreaRes.reasonCode, "outside_service_area");

  // 3. Razorpay pre-payment gate must block orders outside active zones
  const customerId = randomUUID();
  await sql.query(
    "insert into native_customers (id, phone, name) values ($1, '+919840777888', 'Payment Gate Customer')",
    [customerId],
  );
  const blockedOrderId = `EG-GATE-${Date.now()}`;
  await sql.query(
    `insert into native_orders
      (id, customer_id, customer_phone, customer_name, quantity, unit_price_paise, total_paise,
       payment_method, status, partner_shop, partner_name, partner_phone, delivery_otp_encrypted,
       address_label, address_line, city, pincode, latitude, longitude)
     values ($1,$2,'+919840777888','Payment Gate Customer',10,700,7000,'cash_on_delivery','placed','','','','enc','Home','Egmore','Chennai','600008',13.0827,80.2707)`,
    [blockedOrderId, customerId],
  );
  const paymentBlocked = await razorpayMod.verifyOrderEligibilityBeforePayment(sql, blockedOrderId, customerId);
  assert.equal(paymentBlocked.ok, false);
  if (!paymentBlocked.ok) assert.equal(paymentBlocked.status, 409);

  // 4. Sliding window rate limiter enforces request caps
  geoMod.resetGeoStateForTests();
  const key = "geo-test|127.0.0.1";
  assert.equal(geoMod.checkSlidingRateLimit(key, 2, 60_000, 1000).allowed, true);
  assert.equal(geoMod.checkSlidingRateLimit(key, 2, 60_000, 2000).allowed, true);
  const limited = geoMod.checkSlidingRateLimit(key, 2, 60_000, 3000);
  assert.equal(limited.allowed, false);
});

