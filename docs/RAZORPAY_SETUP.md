# Razorpay live integration notes — Spencer's Enterprises

## Server-only environment variables

Configure these in Vercel **Production** for the production project. Do not prefix them with `VITE_`.

- `RAZORPAY_KEY_ID`: live Key ID beginning `rzp_live_`.
- `RAZORPAY_KEY_SECRET`: matching live API secret.
- `RAZORPAY_WEBHOOK_SECRET`: independently generated webhook signing secret; set the identical value in Razorpay Dashboard → Account & Settings → Webhooks.

Never put the API secret or webhook secret in the browser, Android source, APKs, or this repository.

## Production webhook

Configure this URL after the code is merged and deployed:

`https://spencersenterprises.in/api/native/razorpay/webhook`

Subscribe to:

- `payment.captured`
- `order.paid`
- `payment.failed`
- `refund.processed`
- `refund.failed`

The handler validates `X-Razorpay-Signature` against the raw request body and uses `x-razorpay-event-id` for idempotency. Keep the webhook secret identical to `RAZORPAY_WEBHOOK_SECRET`.

## Checkout flow

1. The authenticated customer sends basket quantities and the selected payment method.
2. The server recalculates the price from the server catalogue and creates a Razorpay Order in INR (amount in paise).
3. The local order is saved as `payment_status=created`; its Razorpay order ID is stored.
4. The client opens Standard Checkout with the server-created Razorpay order ID.
5. The browser sends the payment ID, order ID and signature to `/api/native/payments/verify`.
6. The server verifies the HMAC signature, fetches the payment from Razorpay, and checks matching order ID, amount, INR currency and captured status.
7. Only captured/verified orders are visible to vendors and can be assigned or progressed. Webhooks provide the server-to-server fallback if the browser callback is interrupted.

Cash on delivery remains available.

## Refunds

A Razorpay-paid order cancellation requests a full Razorpay refund using a stable idempotency key. The payment status remains `refund_pending` until the refund webhook confirms `refund.processed` or `refund.failed`. COD refunds continue to use the existing internal wallet workflow.

## Current scope and release gates

- The customer **web checkout** has the Standard Checkout selection and callback verification wired.
- Android customer and vendor apps are not yet wired to the native Razorpay SDK.
- Razorpay Route / linked-account vendor split settlements are not implemented; Standard Checkout alone does not create marketplace split transfers.
- Do not accept live customer payments until all three Vercel Production secrets are configured, the migration has run in production, the webhook is configured, and a controlled end-to-end payment/fulfilment/refund verification is complete.
- Do not deploy a preview with production database credentials merely to make live payments work in preview.
