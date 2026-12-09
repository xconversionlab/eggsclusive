# Eggsclusive — Android customer app

**Customer-facing app name:** Eggsclusive  
**Business identity:** Spencer's Enterprises  
**Application ID:** `com.xconversionlab.spencersenterprices`

This is a native Android application built with Kotlin and Jetpack Compose. It does not embed the website.

## Customer app scope

- Secure mobile-number login using the same DiOTP-backed customer API as the web app.
- Fresh Egg ordering (₹7 per egg in the current client brief, minimum 10 eggs).
- Water Can ordering at ₹30 per can.
- A ₹150 bottle deposit per can only when the customer selects that they do not have empty bottles to return.
- Floor delivery fee currently ₹0; change only after the business confirms a fee.
- Order Activity with status, delivery partner details, delivery OTP and cancellation/refund status.
- Up to four named delivery addresses with a map pin, city and pincode.
- Central support tickets submitted to the operations API.
- Server-backed wallet balance and refund transaction history.

Milk and Curd are intentionally not enabled for checkout until the business supplies approved prices, pack sizes and stock rules. Do not infer these values.

## Server API

The Android apps read `API_BASE_URL` at build time (override via `-PAPI_BASE_URL=...` or CI variable `API_BASE_URL`; currently defaults to `https://eggsclusive-preview.vercel.app` until the production custom domain is finalized):

- `POST /api/native/auth/request-otp`
- `POST /api/native/auth/verify-otp`
- `GET /api/native/orders`
- `POST /api/native/orders`
- `GET /api/native/addresses`
- `POST /api/native/addresses`
- `GET /api/native/wallet`
- `POST /api/native/complaints`

Operations endpoints are protected by the `NATIVE_OPS_API_KEY` and are never embedded in the APK.

## Vercel environment variables

Server-only variables required:

| Variable | Purpose |
| --- | --- |
| `SMS_PROVIDER` | Set to `diotp` |
| `DIOTP_API_KEY` | DiOTP Bearer API key (Sensitive, server-only) |
| `TWOFACTOR_API_KEY` | Optional 2Factor API key for transactional order-status SMS only |
| `TWOFACTOR_STATUS_TEMPLATE_ID` | Conditional approved 2Factor transactional template ID for order-status alerts |
| `NATIVE_AUTH_SECRET` | Server-side session/HMAC/OTP-encryption secret (32+ chars) |
| `NATIVE_OPS_API_KEY` | Operations API key |
| `NATIVE_SUPERADMIN_API_KEY` | Super Admin API key |
| `DATABASE_URL` | Persistent Neon/Postgres connection |
| `RAZORPAY_KEY_ID` | Reserved Razorpay Key ID (server-only, disabled until live verified) |
| `RAZORPAY_KEY_SECRET` | Reserved Razorpay Key Secret (server-only, Sensitive) |
| `RAZORPAY_WEBHOOK_SECRET` | Reserved Razorpay Webhook Secret (server-only, Sensitive) |

The database migration files are applied at deployment when `DATABASE_URL` exists. Native authentication, saved addresses, complaints, orders and wallet data deliberately fail closed without persistent Postgres; the in-memory PGLite fallback is not production storage.

## Current external launch blockers

1. Configure a persistent Postgres database and add `DATABASE_URL` to Vercel Production.
2. Configure Razorpay Live (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) and ship verified server-side payment order creation & webhook signature verification before taking real online payments. Current orders are created with `payment_status=pending`; the app must not display them as paid.
3. Set the final production `API_BASE_URL` for both `native-android` and `vendor-android` release builds instead of the preview URL.
4. Configure Android release keystore secrets and signed release APK/AAB builds for Play Store distribution.
5. Confirm business-approved bottle return, floor-delivery, and India DLT transactional SMS template settings before launch.

## Order and wallet rules

- Water Can: ₹30 × quantity.
- Bottle deposit: ₹150 × quantity only when empty bottles are not returned.
- Floor delivery fee: ₹0 until a rate is approved.
- Operations cancellation credits the customer wallet only when the order's payment state is `paid`. Pending/unpaid orders do not create a refund credit.
- DiOTP (`SMS_PROVIDER=diotp`, `DIOTP_API_KEY`) handles authentication OTPs via `/v1/otp/send` and `/v1/otp/verify`. Transactional order-status SMS is sent only when both `TWOFACTOR_API_KEY` and `TWOFACTOR_STATUS_TEMPLATE_ID` are configured; otherwise status changes record `not_configured` explicitly in `native_sms_outbox` and `/admin/native-orders`.

## Build the debug APK

1. Open GitHub → Actions.
2. Select **Build Spencer's Enterprises Native Android APK**.
3. Open the latest successful run on `main`.
4. Download `Spencers-Enterprices-Native-APK`.
5. Extract and install `app-debug.apk` for device testing.

A debug APK is not the signed release needed for a public Play Store launch.
