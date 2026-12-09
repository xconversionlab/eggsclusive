# Environment Variables — Spencer's Enterprises (Eggsclusive)

All runtime secrets are **server-only** and must never be exposed via `VITE_` prefixes, browser bundles, Android APKs, server logs, or API responses.

---

## 1. Final Production Environment Structure

### CORE (Mandatory)
| Variable | Secret? | Purpose & Validation |
| --- | --- | --- |
| `DATABASE_URL` | **Yes (Secret)** | Pooled PostgreSQL connection string (`postgres://...`). Required for persistent customer/vendor/admin APIs and `npm run db:migrate` (`migrations/0001`–`0012`). Local dev falls back to PGLite when unset; API routes fail closed (`503 persistent_database_not_configured`). |
| `NATIVE_AUTH_SECRET` | **Yes (Secret)** | Minimum 32-character secret used for HMAC-SHA256 requester rate-limit hashes (`src/lib/customer-otp.server.ts`) and AES-256-GCM encryption of per-order delivery OTPs (`src/lib/native-api.server.ts`). |
| `NATIVE_OPS_API_KEY` | **Yes (Secret)** | Constant-time (`timingSafeEqual`) API key protecting Operations routes (`/api/native/ops/*`) via `X-Native-Ops-Key`. |
| `NATIVE_SUPERADMIN_API_KEY` | **Yes (Secret)** | Constant-time (`timingSafeEqual`) API key protecting Super Admin routes (`/api/superadmin/*`) via `X-Native-Superadmin-Key`. |

### SMS / OTP — DiOTP (Mandatory for Customer & Vendor Login)
Customer and vendor login OTP authentication uses **DiOTP** (`https://api-diotp.diorbit.com`). On OTP request, the server enforces cooldown and rate limits, calls `POST /v1/otp/send` with `Authorization: Bearer $DIOTP_API_KEY`, and stores only the `diotp:<request_id>` reference in `native_otp_challenges`. On verification, the server calls `POST /v1/otp/verify` with `{ request_id, code }`, counts failed attempts, atomically consumes the challenge once verified, and issues the customer or vendor session.

| Variable | Secret? | Purpose & Validation |
| --- | --- | --- |
| `SMS_PROVIDER` | No (Config) | Set to `diotp` (defaults to `diotp` if unset; fails closed for any other value). |
| `DIOTP_API_KEY` | **Yes (Secret)** | DiOTP Bearer API key passed server-side in `Authorization: Bearer ...` (`src/lib/customer-otp.server.ts`). Never expose in `VITE_*`, browser bundles, logs, or Android APKs. |

### TRANSACTIONAL ORDER-STATUS SMS — Optional 2Factor (Conditional)
| Variable | Secret? | Purpose & Validation |
| --- | --- | --- |
| `TWOFACTOR_API_KEY` | **Yes (Secret)** | Optional 2Factor account API key for transactional order-status SMS only (`POST https://2factor.in/API/V1/ADDON_SERVICES/SEND/TSMS`). Login OTP never uses 2Factor. |
| `TWOFACTOR_STATUS_TEMPLATE_ID` | Server Config | Optional approved 2Factor transactional DLT template ID (`template_id`) for order-status alerts. If unset (or if `TWOFACTOR_API_KEY` is unset), status updates save normally and record `status = 'not_configured'` in `native_sms_outbox` and `/admin/native-orders`. |

### PAYMENTS — Razorpay Live (Reserved Server-Only, Currently Disabled)
Prepared in `src/lib/config.server.ts` and `src/lib/razorpay.server.ts`. Online payments stay disabled (`RAZORPAY_PAYMENTS_ENABLED = false`) while Cash on Delivery remains active.

| Variable | Secret? | Purpose & Validation |
| --- | --- | --- |
| `RAZORPAY_KEY_ID` | Server Config | Razorpay Key ID used server-side for order creation (`/api/native/payments/razorpay/order`). |
| `RAZORPAY_KEY_SECRET` | **Yes (Secret)** | Razorpay Key Secret used for server-side order creation and HMAC-SHA256 payment signature verification (`/api/native/payments/razorpay/verify`). |
| `RAZORPAY_WEBHOOK_SECRET` | **Yes (Secret)** | Razorpay Webhook Secret used to verify `X-Razorpay-Signature` before idempotent event processing (`/api/native/payments/razorpay/webhook`). |

### MAPS & GEOCODING — Optional MapLibre + OpenStreetMap
The storefront, vendor portal, and superadmin coverage console render OpenStreetMap data via MapLibre GL JS and proxy address searches/reverse lookups through server-side routes (`/api/native/geocode/*`) with rate limiting and caching.
| Variable | Secret? | Purpose & Validation |
| --- | --- | --- |
| `VITE_MAP_STYLE_URL` | No (Client Config) | Optional MapLibre style JSON URL (defaults to `https://tiles.openfreemap.org/styles/liberty` with OSM raster fallback). Set a commercial MapLibre-compatible tile style URL (e.g. MapTiler/Protomaps) for high production traffic. |
| `GEOCODER_BASE_URL` | No (Server Config) | Optional Nominatim-compatible geocoding base URL (defaults to `https://nominatim.openstreetmap.org`). |
| `GEOCODER_CONTACT_EMAIL` | No (Server Config) | Optional contact email included in the server `User-Agent` header sent to Nominatim per OSM usage policy. |

### CONDITIONAL / BUILD-TIME ONLY (GitHub Actions for Android Releases — NOT Vercel)
| Variable | Secret? | Mandatory / Conditional | Purpose |
| --- | --- | --- | --- |
| `API_BASE_URL` | No (Repo Variable) | Temporary / Conditional | Passed to `native-android` & `vendor-android` Gradle builds (`BuildConfig.API_BASE_URL`). Temporarily defaults to `https://eggsclusive-preview.vercel.app` when unset; override to the production domain in GitHub Actions `vars.API_BASE_URL` before release. |
| `ANDROID_KEYSTORE_BASE64` | **Yes (CI Secret)** | Conditional (Release APKs) | Base64-encoded JKS/PKCS12 signing keystore decoded only during release workflows. |
| `ANDROID_KEYSTORE_PASSWORD` | **Yes (CI Secret)** | Conditional (Release APKs) | Android release keystore password. |
| `ANDROID_KEY_ALIAS` | **Yes (CI Secret)** | Conditional (Release APKs) | Android release key alias. |
| `ANDROID_KEY_PASSWORD` | **Yes (CI Secret)** | Conditional (Release APKs) | Android release key password. |

---

## 2. Vercel Environment Targets

Configure runtime variables in **Vercel Project → Settings → Environment Variables**:
- **Production**: `DATABASE_URL`, `NATIVE_AUTH_SECRET`, `NATIVE_OPS_API_KEY`, `NATIVE_SUPERADMIN_API_KEY`, `SMS_PROVIDER=diotp`, `DIOTP_API_KEY`, optional `TWOFACTOR_API_KEY` + `TWOFACTOR_STATUS_TEMPLATE_ID` (for transactional order-status SMS), plus `RAZORPAY_*` only when live payment verification is enabled.
- **Preview**: Use an isolated preview Neon branch and separate test credentials if Preview deployments test login/orders. Never place production `DATABASE_URL` or live Razorpay secrets on untrusted preview branches.
- **Development**: Keep empty in Vercel; local `npm run dev` boots on PGLite without credentials, or use gitignored `.env.local` for local integration testing.

---

## 3. Variables Safe to Delete Immediately

All references to Twilio, 2Factor login OTP templates, Grok builder, Better Auth, and unused multiplayer variables have been removed from the codebase and can be safely deleted from Vercel across **Production**, **Preview**, and **Development**:
- **Removed Twilio Variables**:
  `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_VERIFY_SERVICE_SID`, `TWILIO_MESSAGING_SERVICE_SID`, `TWILIO_FROM_NUMBER`, `TWILIO_STATUS_CONTENT_SID`
- **Removed 2Factor Login OTP Variable**:
  `TWOFACTOR_OTP_TEMPLATE_NAME` (also remove `TWOFACTOR_API_KEY` and `TWOFACTOR_STATUS_TEMPLATE_ID` if transactional order-status SMS is not being used)
- **Obsolete Grok Builder & Connector Variables**:
  `GROK_AUTH_ISSUER`, `GROK_AUTH_CLIENT_ID`, `GROK_AUTH_CLIENT_SECRET`, `GROK_PROJECT_ID`, `GROK_GATE_ORIGIN`, `GROK_CONNECTORS_URL`, `GROK_CONNECTOR_ACCESS_TOKEN` (and any `GROK_CONNECTOR_ACCESS_*`), `VITE_AUTH_ENABLED`, `VITE_PUBLIC_HOSTNAME`, `VITE_PROJECT_ID`, `VITE_GROK_EXTENSIONS`, `VITE_OG_SERVICE_URL`, `X_CREATOR`, `X_CREATOR_ID`
- **Obsolete Better Auth Variables**:
  `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`
- **Obsolete Multiplayer Variable**:
  `VITE_STUN_URLS`

---

## 4. Variables Retained Temporarily

- **`API_BASE_URL` preview fallback (`https://eggsclusive-preview.vercel.app`)**: Retained in `native-android/app/build.gradle.kts` and `vendor-android/app/build.gradle.kts` until the final production domain is set in `vars.API_BASE_URL` and production APKs are verified.

---

## 5. Razorpay Live Integration & Setup Instructions

1. Generate Live API Keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) in the Razorpay Dashboard and add them as **server-only** Production variables in Vercel (never `VITE_*`, never in Android Gradle/strings).
2. Configure a Webhook pointing to `https://<production-domain>/api/native/payments/razorpay/webhook` for `payment.captured` and `order.paid`, and save the signing secret to `RAZORPAY_WEBHOOK_SECRET`.
3. Keep `RAZORPAY_PAYMENTS_ENABLED = false` in `src/lib/razorpay.server.ts` until end-to-end verification confirms authenticated server order creation, HMAC payment signature verification, HMAC webhook signature verification, and idempotent webhook processing.
