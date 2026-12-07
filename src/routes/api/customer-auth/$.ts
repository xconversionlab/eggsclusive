import { createFileRoute } from "@tanstack/react-router";
import {
  clearCustomerSessionCookie,
  customerAuthJson,
  customerSessionCookie,
  getCustomerSession,
  isCustomerAuthConfigured,
  requestCustomerOtp,
  revokeCustomerSession,
  verifyCustomerOtp,
} from "@/lib/customer-otp.server";
import { dbSource } from "@/lib/db";

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function unavailable(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const status = message === "persistent_database_not_configured" || message === "native_auth_not_configured" ? 503 : 500;
  return customerAuthJson({
    ok: false,
    error: status === 503
      ? "Customer sign-in is not configured yet. Please try again later."
      : "The request could not be completed. Please try again.",
  }, status);
}

export const Route = createFileRoute("/api/customer-auth/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        try {
          if (pathname === "/api/customer-auth/session" || pathname === "/api/customer-auth") {
            const customer = await getCustomerSession(request);
            return customerAuthJson({
              ok: true,
              authenticated: Boolean(customer),
              ...(customer ? { customer } : {}),
            });
          }
          if (pathname === "/api/customer-auth/health") {
            return customerAuthJson({
              ok: true,
              databaseReady: dbSource === "neon",
              smsConfigured: isCustomerAuthConfigured(),
            });
          }
          return customerAuthJson({ ok: false, error: "Not found." }, 404);
        } catch (error) {
          return unavailable(error);
        }
      },
      POST: async ({ request }) => {
        const pathname = new URL(request.url).pathname;
        if (!sameOrigin(request)) {
          return customerAuthJson({ ok: false, error: "Request origin could not be verified." }, 403);
        }
        if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
          return customerAuthJson({ ok: false, error: "Expected a JSON request." }, 415);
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
          if (pathname === "/api/customer-auth/request-otp" || body.action === "request-otp") {
            const requester =
              request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
              request.headers.get("x-real-ip") ??
              "unknown";
            const result = await requestCustomerOtp(body.phone, requester);
            return result.ok
              ? customerAuthJson(result)
              : customerAuthJson({ ok: false, error: result.error }, result.status);
          }

          if (pathname === "/api/customer-auth/verify-otp" || body.action === "verify-otp") {
            const result = await verifyCustomerOtp(body.phone, body.code, body.name);
            if (!result.ok) return customerAuthJson({ ok: false, error: result.error }, result.status);
            return customerAuthJson(
              { ok: true, customer: result.customer, expiresInSeconds: result.expiresInSeconds },
              200,
              { "Set-Cookie": customerSessionCookie(result.token) },
            );
          }

          if (pathname === "/api/customer-auth/logout" || body.action === "logout") {
            await revokeCustomerSession(request);
            return customerAuthJson({ ok: true }, 200, { "Set-Cookie": clearCustomerSessionCookie() });
          }

          return customerAuthJson({ ok: false, error: "Not found." }, 404);
        } catch (error) {
          return unavailable(error);
        }
      },
    },
  },
});
