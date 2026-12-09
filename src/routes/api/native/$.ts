import { createFileRoute } from "@tanstack/react-router";
import {
  apiJson,
  createNativeComplaint,
  createNativeOrder,
  getNativeCatalog,
  getOperationsNativeCatalog,
  updateOperationsNativeCatalog,
  getNativeWallet,
  listNativeCustomerAddresses,
  listNativeCustomerComplaints,
  listNativeOrders,
  listOperationsNativeComplaints,
  listOperationsNativeOrders,
  saveNativeCustomerAddresses,
  requestPhoneOtp,
  updateNativeOrderStatus,
  verifyPhoneOtp,
} from "@/lib/native-api.server";
import { getConfigHealth } from "@/lib/config.server";
import { dbSource, getSql } from "@/lib/db";
import { evaluateDeliveryEligibility, validateCoordinates } from "@/lib/delivery-eligibility.server";
import {
  checkSlidingRateLimit,
  extractRequesterKey,
  reverseGeocodePlace,
  searchPlaces,
} from "@/lib/geo.server";
import {
  createRazorpayOrderForCustomer,
  processRazorpayWebhook,
  verifyRazorpayPaymentForCustomer,
} from "@/lib/razorpay.server";

export const Route = createFileRoute("/api/native/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const pathname = url.pathname;
        try {
          if (pathname === "/api/native/health") {
            const health = getConfigHealth();
            return apiJson({
              ok: true,
              persistentDatabaseReady: health.persistentDatabaseReady,
              authSecretConfigured: health.authSecretConfigured,
              opsAuthConfigured: health.opsAuthConfigured,
              superAdminAuthConfigured: health.superAdminAuthConfigured,
              smsProvider: health.smsProvider,
              otpConfigured: health.otpConfigured,
              orderStatusSmsConfigured: health.orderStatusSmsConfigured,
              razorpayConfigured: health.razorpayConfigured,
              razorpayWebhookConfigured: health.razorpayWebhookConfigured,
              onlinePaymentsEnabled: health.onlinePaymentsEnabled,
            });
          }
          if (pathname === "/api/native/catalog") return apiJson(await getNativeCatalog());
          if (pathname === "/api/native/geocode/search") {
            const limit = checkSlidingRateLimit(extractRequesterKey(request, "geo-search"), 25, 60_000);
            if (!limit.allowed) {
              return apiJson({ ok: false, error: "Too many location searches. Wait a few seconds and try again." }, 429);
            }
            const result = await searchPlaces(url.searchParams.get("q"));
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/geocode/reverse") {
            const limit = checkSlidingRateLimit(extractRequesterKey(request, "geo-reverse"), 30, 60_000);
            if (!limit.allowed) {
              return apiJson({ ok: false, error: "Too many map lookups. Move the pin again in a moment." }, 429);
            }
            const result = await reverseGeocodePlace(
              url.searchParams.get("lat"),
              url.searchParams.get("lng"),
            );
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/complaints") {
            const result = await listNativeCustomerComplaints(request);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
          }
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
        if (pathname === "/api/native/payments/razorpay/webhook") {
          try {
            const rawBody = await request.text();
            const result = await processRazorpayWebhook(request, rawBody);
            return result.ok ? apiJson(result) : apiJson({ ok: false, error: result.error }, result.status);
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
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return apiJson({ ok: false, error: "Invalid JSON request." }, 400);
        }
        try {
          if (pathname === "/api/native/delivery/check") {
            if (dbSource !== "neon") {
              return apiJson({ ok: false, error: "The shared database is not connected yet." }, 503);
            }
            const limit = checkSlidingRateLimit(extractRequesterKey(request, "delivery-check"), 60, 60_000);
            if (!limit.allowed) {
              return apiJson({ ok: false, error: "Too many availability checks. Wait a moment and retry." }, 429);
            }
            const value = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
            const coords = validateCoordinates(Number(value.latitude), Number(value.longitude));
            if (!coords) {
              return apiJson({ ok: false, error: "Provide valid latitude and longitude coordinates." }, 400);
            }
            const quantitiesObj = value.quantities && typeof value.quantities === "object" && !Array.isArray(value.quantities)
              ? (value.quantities as Record<string, unknown>)
              : undefined;
            const quantities = quantitiesObj
              ? {
                  egg: Number(quantitiesObj.egg ?? 0),
                  water: Number(quantitiesObj.water ?? 0),
                  milk: Number(quantitiesObj.milk ?? 0),
                  curd: Number(quantitiesObj.curd ?? 0),
                }
              : undefined;
            const sql = await getSql();
            const result = await evaluateDeliveryEligibility(sql, {
              latitude: coords.latitude,
              longitude: coords.longitude,
              quantities,
              requireInventory: Boolean(quantities),
            });
            return apiJson({
              ok: true,
              deliverable: result.deliverable,
              reasonCode: result.reasonCode,
              message: result.customerMessage,
              zoneName: result.selectedVendor?.zoneName ?? null,
              distanceMeters: result.nearestZoneDistanceMeters,
              coveringVendorCount: result.coveringZoneCount,
            });
          }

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
          if (pathname === "/api/native/orders") {
            const result = await createNativeOrder(request, body);
            return result.ok
              ? apiJson(result, 201)
              : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/payments/razorpay/order") {
            const result = await createRazorpayOrderForCustomer(request, body);
            return result.ok
              ? apiJson(result)
              : apiJson({ ok: false, error: result.error }, result.status);
          }
          if (pathname === "/api/native/payments/razorpay/verify") {
            const result = await verifyRazorpayPaymentForCustomer(request, body);
            return result.ok
              ? apiJson(result)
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
