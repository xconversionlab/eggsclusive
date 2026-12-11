import { createFileRoute } from "@tanstack/react-router";
import { apiJson } from "@/lib/native-api.server";
import { isSameOriginRequest } from "@/lib/customer-otp.server";
import {
  clearVendorSessionCookie,
  getVendorCoverage,
  getVendorSession,
  getVendorStock,
  listVendorOrders,
  logoutVendor,
  requestVendorOtp,
  registerVendor,
  submitVendorCoverageRequest,
  updateVendorLocation,
  updateVendorOrderStatus,
  updateVendorProfile,
  updateVendorStock,
  vendorAuthJson,
  vendorSessionCookie,
  verifyVendorOtp,
} from "@/lib/vendor-api.server";

export const Route = createFileRoute("/api/vendor/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        try {
          if (pathname === "/api/vendor/session") {
            const result = await getVendorSession(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/orders") {
            const result = await listVendorOrders(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/stock") {
            const result = await getVendorStock(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/coverage") {
            const result = await getVendorCoverage(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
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
      POST: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        if (!request.headers.get("authorization") && !isSameOriginRequest(request)) {
          return apiJson({ ok: false, error: "Request origin could not be verified." }, 403);
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return apiJson({ ok: false, error: "Invalid JSON request." }, 400);
        }
        try {
          if (pathname === "/api/vendor/auth/register") {
            const result = await registerVendor(body);
            return result.ok ? apiJson(result, 201) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/auth/request-otp") {
            const requester = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
              ?? request.headers.get("x-real-ip") ?? "vendor-android";
            const value = body as Record<string, unknown>;
            const result = await requestVendorOtp(value?.phone, requester);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/auth/verify-otp") {
            const value = body as Record<string, unknown>;
            const result = await verifyVendorOtp(value?.phone, value?.code, value?.name);
            if (!result.ok) {
              return apiJson({ ok: false, error: result.error }, result.status);
            }
            return vendorAuthJson(result, 200, {
              "Set-Cookie": vendorSessionCookie(result.token),
            });
          }
          if (pathname === "/api/vendor/logout") {
            const result = await logoutVendor(request);
            return vendorAuthJson(result, 200, {
              "Set-Cookie": clearVendorSessionCookie(),
            });
          }
          if (pathname === "/api/vendor/stock") {
            const result = await updateVendorStock(request, body);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/profile") {
            const result = await updateVendorProfile(request, body);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/location") {
            const result = await updateVendorLocation(request, body);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/vendor/coverage/requests") {
            const result = await submitVendorCoverageRequest(request, body);
            return result.ok ? apiJson(result, 201) : apiJson({ ok: false, error: result.error }, result.status);
          }
          const orderPrefix = "/api/vendor/orders/";
          if (pathname.startsWith(orderPrefix) && pathname.endsWith("/status")) {
            const orderId = decodeURIComponent(pathname.slice(orderPrefix.length, -"/status".length));
            const result = await updateVendorOrderStatus(orderId, request, body);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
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
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "86400",
        },
      }),
    },
  },
});
