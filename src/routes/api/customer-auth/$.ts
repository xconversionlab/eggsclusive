import { createFileRoute } from "@tanstack/react-router";
import { getConfigHealth } from "@/lib/config.server";
import {
  clearCustomerSessionCookie,
  customerAuthJson,
  customerSessionCookie,
  getCustomerSession,
  isSameOriginRequest,
  requestCustomerOtp,
  revokeCustomerSession,
  verifyCustomerOtp,
} from "@/lib/customer-otp.server";
import { dbSource } from "@/lib/db";

export const Route = createFileRoute("/api/customer-auth/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        try {
          if (pathname === "/api/customer-auth/session") {
            if (dbSource !== "neon") {
              return customerAuthJson({ ok: true, authenticated: false, databaseReady: false });
            }
            const customer = await getCustomerSession(request);
            return customer
              ? customerAuthJson({ ok: true, authenticated: true, customer })
              : customerAuthJson({ ok: true, authenticated: false, databaseReady: true });
          }
          if (pathname === "/api/customer-auth/health") {
            const health = getConfigHealth();
            return customerAuthJson({
              ok: true,
              databaseReady: health.persistentDatabaseReady,
              authSecretConfigured: health.authSecretConfigured,
              smsConfigured: health.otpConfigured,
            });
          }
          return customerAuthJson({ ok: false, error: "Not found." }, 404);
        } catch (error) {
          const message = error instanceof Error ? error.message : "request_failed";
          const status = message === "persistent_database_not_configured" ? 503 : 500;
          return customerAuthJson(
            {
              ok: false,
              error:
                status === 503
                  ? "Customer sign-in is not ready yet. The shared database must finish provisioning."
                  : "Your session could not be checked. Please refresh and try again.",
            },
            status,
          );
        }
      },
      POST: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
          return customerAuthJson({ ok: false, error: "Expected a JSON request." }, 415);
        }
        if (!isSameOriginRequest(request)) {
          return customerAuthJson(
            { ok: false, error: "This request could not be verified. Refresh the page and try again." },
            403,
          );
        }

        let body: Record<string, unknown>;
        try {
          const value: unknown = await request.json();
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            return customerAuthJson({ ok: false, error: "Invalid request." }, 400);
          }
          body = value as Record<string, unknown>;
        } catch {
          return customerAuthJson({ ok: false, error: "Invalid JSON request." }, 400);
        }

        try {
          if (pathname === "/api/customer-auth/request-otp") {
            const requester =
              request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
              request.headers.get("x-real-ip") ??
              "unknown";
            const result = await requestCustomerOtp(body.phone, requester);
            return result.ok
              ? customerAuthJson(result)
              : customerAuthJson({ ok: false, error: result.error }, result.status);
          }

          if (pathname === "/api/customer-auth/verify-otp") {
            const result = await verifyCustomerOtp(body.phone, body.code, body.name);
            return result.ok
              ? customerAuthJson(
                  { ok: true, customer: result.customer, expiresInSeconds: result.expiresInSeconds },
                  200,
                  { "Set-Cookie": customerSessionCookie(result.token) },
                )
              : customerAuthJson({ ok: false, error: result.error }, result.status);
          }

          if (pathname === "/api/customer-auth/logout") {
            if (dbSource === "neon") {
              await revokeCustomerSession(request);
            }
            return customerAuthJson({ ok: true }, 200, { "Set-Cookie": clearCustomerSessionCookie() });
          }

          return customerAuthJson({ ok: false, error: "Not found." }, 404);
        } catch (error) {
          const message = error instanceof Error ? error.message : "request_failed";
          const status =
            message === "persistent_database_not_configured"
              ? 503
              : message === "native_auth_not_configured"
                ? 503
                : 500;
          return customerAuthJson(
            {
              ok: false,
              error:
                status === 503
                  ? message === "native_auth_not_configured"
                    ? "The customer authentication security secret is not configured."
                    : "Customer sign-in is not ready yet. The shared database must finish provisioning."
                  : "The request could not be completed. Please try again.",
            },
            status,
          );
        }
      },
    },
  },
});
