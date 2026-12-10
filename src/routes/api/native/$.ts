import { createFileRoute } from "@tanstack/react-router";
import {
  apiJson,
  createNativeComplaint,
  createNativeOrder,
  getNativeCatalog,
  handleRazorpayWebhook,
  verifyRazorpayPayment,
  getOperationsNativeCatalog,
  updateOperationsNativeCatalog,
  getNativeWallet,
  listNativeCustomerAddresses,
  listNativeOrders,
  listOperationsNativeComplaints,
  listOperationsNativeOrders,
  saveNativeCustomerAddresses,
  requestPhoneOtp,
  updateNativeOrderStatus,
  verifyPhoneOtp,
} from "@/lib/native-api.server";
import { dbSource } from "@/lib/db";
import { isCustomerAuthConfigured } from "@/lib/customer-otp.server";

export const Route = createFileRoute("/api/native/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        try {
          if (pathname === "/api/native/health") {
            return apiJson({
              ok: true,
              persistentDatabaseReady: dbSource === "neon",
              otpConfigured: isCustomerAuthConfigured(),
            });
          }
          if (pathname === "/api/native/catalog") return apiJson(await getNativeCatalog());
          if (pathname === "/api/native/ops/catalog") {
            const result = await getOperationsNativeCatalog(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/orders") {
            const result = await listNativeOrders(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/addresses") {
            const result = await listNativeCustomerAddresses(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/wallet") {
            const result = await getNativeWallet(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/ops/complaints") {
            const result = await listOperationsNativeComplaints(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/ops/orders") {
            const result = await listOperationsNativeOrders(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          return apiJson({ ok: false, error: "Not found." }, 404);
        } catch (error) {
          const message = error instanceof Error ? error.message : "request_failed";
          const status = message === "persistent_database_not_configured" || message.includes("razorpay_not_configured") || message.includes("razorpay_webhook_not_configured") ? 503 : message === "razorpay_request_failed" ? 502 : 500;
          return apiJson({
            ok: false,
            error: status === 503
              ? "The shared database is not connected yet. Install the database integration and redeploy."
              : "The request could not be completed.",
          }, status);
        }
      },
      POST: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/api/native/razorpay/webhook") {
          try {
            const rawBody = await request.text();
            const result = await handleRazorpayWebhook(
              rawBody,
              request.headers.get("x-razorpay-signature"),
              request.headers.get("x-razorpay-event-id"),
            );
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          } catch (error) {
            const message = error instanceof Error ? error.message : "webhook_failed";
            const status = message.includes("not_configured") ? 503 : 500;
            return apiJson({ ok: false, error: status === 503 ? "Razorpay webhook is not configured." : "Webhook processing failed." }, status);
          }
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return apiJson({ ok: false, error: "Invalid JSON request." }, 400);
        }
        try {
          if (pathname === "/api/native/auth/request-otp") {
            const requester = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? request.headers.get("x-real-ip") ?? "native-android";
            const result = await requestPhoneOtp((body as Record<string, unknown>)?.phone, requester);
            return result.ok
              ? apiJson(result)
              : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/auth/verify-otp") {
            const value = body as Record<string, unknown>;
            const result = await verifyPhoneOtp(value?.phone, value?.code, value?.name);
            return result.ok
              ? apiJson(result)
              : apiJson({ ok: false, error: result.error }, result.status);
          }

          if (pathname === "/api/native/complaints") {
            const result = await createNativeComplaint(request, body);
            return result.ok
              ? apiJson(result, 201)
              : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/addresses") {
            const result = await saveNativeCustomerAddresses(request, body);
            return result.ok
              ? apiJson(result)
              : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/ops/catalog") {
            const result = await updateOperationsNativeCatalog(request, body);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/payments/verify") {
            const result = await verifyRazorpayPayment(request, body);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/orders") {
            const result = await createNativeOrder(request, body);
            return result.ok
              ? apiJson(result, 201)
              : apiJson({ ok: false, error: result.error }, result.status);
          }
          const statusMatch = /^\/api\/native\/ops\/orders\/([A-Za-z0-9_-]+)\/status$/.exec(pathname);
          if (statusMatch) {
            const result = await updateNativeOrderStatus(decodeURIComponent(statusMatch[1]), request, body);
            return result.ok
              ? apiJson(result)
              : apiJson({ ok: false, error: result.error }, result.status);
          }
          return apiJson({ ok: false, error: "Not found." }, 404);
        } catch (error) {
          const message = error instanceof Error ? error.message : "request_failed";
          const status = message === "persistent_database_not_configured" ? 503 : 500;
          return apiJson({
            ok: false,
            error: status === 503
              ? "The shared database is not connected yet. Install the database integration and redeploy."
              : "The request could not be completed.",
          }, status);
        }
      },
      OPTIONS: async () => new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Native-Ops-Key",
          "Access-Control-Max-Age": "86400",
        },
      }),
    },
  },
});
