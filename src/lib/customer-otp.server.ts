import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { dbSource, getSql, type Sql } from "@/lib/db";
import {
  getAuthSecret,
  getDiotpConfig,
  getSmsProvider,
} from "@/lib/config.server";

const DIOTP_API_BASE = "https://api-diotp.diorbit.com";
const DIOTP_CHALLENGE_PREFIX = "diotp:";
const OTP_TTL_SECONDS = 5 * 60;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_DAYS = 30;
const SESSION_COOKIE = "spencers_customer_session";

export function customerAuthJson(body: unknown, status = 200, headers?: HeadersInit) {
  const output = new Headers(headers);
  output.set("Cache-Control", "no-store, private");
  output.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers: output });
}

export function normalizeIndianPhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/\D/g, "");
  const national = digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(national) ? `+91${national}` : null;
}

function sessionDigest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function requirePersistentDatabase() {
  if (dbSource !== "neon") throw new Error("persistent_database_not_configured");
}

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const split = part.trim().indexOf("=");
    if (split < 0) continue;
    if (part.trim().slice(0, split) === name) {
      try {
        return decodeURIComponent(part.trim().slice(split + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function customerSessionCookie(token: string) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearCustomerSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

type DiotpErrorEnvelope = {
  error?: {
    code?: string;
    message?: string;
    request_id?: string;
  };
};

type DiotpSendResult =
  | { ok: true; requestId: string; expiresAtIso: string; expiresInSeconds: number }
  | { ok: false; status: number; error: string };

async function sendDiotpOtp(phone: string, idempotencyKey: string): Promise<DiotpSendResult> {
  if (getSmsProvider() !== "diotp") {
    return {
      ok: false,
      status: 503,
      error: "SMS service is temporarily unavailable. Please contact Spencer's support.",
    };
  }
  const config = getDiotpConfig();
  if (!config) {
    return {
      ok: false,
      status: 503,
      error: "SMS service is temporarily unavailable. Please contact Spencer's support.",
    };
  }

  const nationalPhone = phone.startsWith("+91") ? phone.slice(3) : phone.replace(/\D/g, "");
  let response: Response;
  try {
    response = await fetch(`${DIOTP_API_BASE}/v1/otp/send`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        to: nationalPhone,
        country_code: 91,
        channel: "sms",
        purpose: "login",
      }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    return {
      ok: false,
      status: 502,
      error: "DiOTP SMS gateway could not be reached. Please try again.",
    };
  }

  const payload = (await response.json().catch(() => ({}))) as DiotpErrorEnvelope & {
    request_id?: string;
    channel?: string;
    expires_at?: string;
  };
  const requestId =
    typeof payload.request_id === "string" ? payload.request_id.trim() : "";

  if (!response.ok || !requestId || requestId.length > 160 || /\s/.test(requestId)) {
    const providerCode = typeof payload.error?.code === "string" ? payload.error.code.trim().toLowerCase() : "";
    console.error("[customer-otp] DiOTP OTP delivery failed", {
      httpStatus: response.status,
      errorCode: providerCode || null,
    });
    if (providerCode === "trial_restricted") {
      return { ok: false, status: 503, error: "SMS login is temporarily limited to the registered test number. Please contact Spencer's support." };
    }
    if (providerCode === "account_suspended") {
      return { ok: false, status: 503, error: "SMS login is temporarily unavailable. Please contact Spencer's support." };
    }
    if (providerCode === "trial_used_up") {
      return { ok: false, status: 503, error: "SMS test allowance is exhausted. Please contact Spencer's support." };
    }
    if (providerCode === "test_limit") {
      return { ok: false, status: 429, error: "SMS test limit reached. Please try again later." };
    }
    if (response.status === 401 || response.status === 403 || providerCode === "unauthorized") {
      return {
        ok: false,
        status: 503,
        error: "SMS authentication is temporarily unavailable. Please contact Spencer's support.",
      };
    }
    if (
      response.status === 402 ||
      providerCode === "trial_used_up" ||
      providerCode === "insufficient_balance"
    ) {
      return {
        ok: false,
        status: 503,
        error: "OTP delivery is temporarily unavailable due to DiOTP account balance or trial limits.",
      };
    }
    if (response.status === 429) {
      return {
        ok: false,
        status: 429,
        error: "Too many OTP requests reached the SMS provider. Please wait before trying again.",
      };
    }
    return {
      ok: false,
      status: 502,
      error: "DiOTP did not accept the OTP request. Please try again.",
    };
  }

  const nowMs = Date.now();
  const parsedExpiresMs = typeof payload.expires_at === "string" ? Date.parse(payload.expires_at) : Number.NaN;
  const validExpiresMs =
    Number.isFinite(parsedExpiresMs) &&
    parsedExpiresMs > nowMs + 30_000 &&
    parsedExpiresMs <= nowMs + 30 * 60_000
      ? parsedExpiresMs
      : nowMs + OTP_TTL_SECONDS * 1000;

  return {
    ok: true,
    requestId,
    expiresAtIso: new Date(validExpiresMs).toISOString(),
    expiresInSeconds: Math.max(60, Math.round((validExpiresMs - nowMs) / 1000)),
  };
}

type DiotpVerifyResult =
  | { ok: true }
  | {
      ok: false;
      outcome: "config_error" | "gateway_error" | "invalid_code" | "too_many_attempts" | "expired" | "already_used";
      status: number;
      error: string;
    };

async function verifyDiotpOtp(requestId: string, code: string): Promise<DiotpVerifyResult> {
  if (getSmsProvider() !== "diotp") {
    return {
      ok: false,
      outcome: "config_error",
      status: 503,
      error: "SMS service is temporarily unavailable. Please contact Spencer's support.",
    };
  }
  const config = getDiotpConfig();
  if (!config) {
    return {
      ok: false,
      outcome: "config_error",
      status: 503,
      error: "SMS service is temporarily unavailable. Please contact Spencer's support.",
    };
  }

  let response: Response;
  try {
    response = await fetch(`${DIOTP_API_BASE}/v1/otp/verify`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        request_id: requestId,
        code,
      }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    return {
      ok: false,
      outcome: "gateway_error",
      status: 502,
      error: "DiOTP verification service could not be reached. Please try again.",
    };
  }

  const payload = (await response.json().catch(() => ({}))) as DiotpErrorEnvelope & {
    request_id?: string;
    verified?: boolean;
    verified_at?: string;
  };
  const providerCode = typeof payload.error?.code === "string" ? payload.error.code.trim().toLowerCase() : "";

  if (response.ok) {
    const requestMatches =
      typeof payload.request_id !== "string" || payload.request_id.trim() === requestId;
    if (payload.verified === true && requestMatches) {
      return { ok: true };
    }
    return {
      ok: false,
      outcome: "invalid_code",
      status: 400,
      error: "Incorrect OTP. Please try again.",
    };
  }

  if (response.status === 401 || response.status === 403 || providerCode === "unauthorized") {
    return {
      ok: false,
      outcome: "config_error",
      status: 503,
      error: "SMS authentication is temporarily unavailable. Please contact Spencer's support.",
    };
  }
  if (response.status === 429 || providerCode === "too_many_attempts") {
    return {
      ok: false,
      outcome: "too_many_attempts",
      status: 429,
      error: "Too many incorrect attempts. Request a new OTP.",
    };
  }
  if (response.status === 409 || providerCode === "already_verified") {
    return {
      ok: false,
      outcome: "already_used",
      status: 400,
      error: "OTP has expired or was already used. Request a new code.",
    };
  }
  if (response.status === 410 || response.status === 404 || providerCode === "expired" || providerCode === "not_found") {
    return {
      ok: false,
      outcome: "expired",
      status: 400,
      error: "OTP expired. Request a new code.",
    };
  }
  if (response.status === 400 || response.status === 422 || providerCode === "invalid_code") {
    return {
      ok: false,
      outcome: "invalid_code",
      status: 400,
      error: "Incorrect OTP. Please try again.",
    };
  }

  return {
    ok: false,
    outcome: "gateway_error",
    status: 502,
    error: "DiOTP verification failed. Please try again.",
  };
}

export async function requestCustomerOtpWithSql(
  sql: Sql,
  phoneInput: unknown,
  requesterInput: unknown,
) {
  const phone = normalizeIndianPhone(phoneInput);
  if (!phone) return { ok: false as const, status: 400, error: "Enter a valid 10-digit Indian mobile number." };

  const secret = getAuthSecret();
  const requester = typeof requesterInput === "string" && requesterInput.trim()
    ? requesterInput.trim().slice(0, 160)
    : "unknown";
  const requesterHash = createHmac("sha256", secret).update("requester|" + requester).digest("hex");

  const recentPhone = await sql.query<{ last_at: string | null; count: number }>(
    "select max(created_at) as last_at, count(*)::int as count from native_otp_challenges where phone = $1 and created_at > now() - interval '1 hour'",
    [phone],
  );
  const phoneCount = Number(recentPhone[0]?.count ?? 0);
  const lastAt = recentPhone[0]?.last_at ? new Date(recentPhone[0].last_at).getTime() : 0;
  if (lastAt && Date.now() - lastAt < OTP_RESEND_SECONDS * 1000) {
    return { ok: false as const, status: 429, error: "Please wait before requesting another OTP." };
  }
  if (phoneCount >= OTP_MAX_PER_HOUR) {
    return { ok: false as const, status: 429, error: "OTP request limit reached for this number. Try again after an hour." };
  }
  const recentRequester = await sql.query<{ count: number }>(
    "select count(*)::int as count from native_otp_challenges where requester_hash = $1 and created_at > now() - interval '1 hour'",
    [requesterHash],
  );
  if (Number(recentRequester[0]?.count ?? 0) >= 15) {
    return { ok: false as const, status: 429, error: "Too many OTP requests from this connection. Try again later." };
  }

  const challengeId = randomUUID();
  const delivery = await sendDiotpOtp(phone, challengeId);
  if (!delivery.ok) return delivery;

  const challengeRef = `${DIOTP_CHALLENGE_PREFIX}${delivery.requestId}`;
  await sql.query(
    "insert into native_otp_challenges (id, phone, requester_hash, otp_hash, expires_at) values ($1, $2, $3, $4, $5::timestamptz)",
    [challengeId, phone, requesterHash, challengeRef, delivery.expiresAtIso],
  );
  return {
    ok: true as const,
    phone,
    expiresInSeconds: delivery.expiresInSeconds,
    resendAfterSeconds: OTP_RESEND_SECONDS,
  };
}

export async function requestCustomerOtp(phoneInput: unknown, requesterInput: unknown) {
  requirePersistentDatabase();
  const sql = await getSql();
  return requestCustomerOtpWithSql(sql, phoneInput, requesterInput);
}

export async function verifyCustomerOtpWithSql(
  sql: Sql,
  phoneInput: unknown,
  codeInput: unknown,
  nameInput: unknown,
) {
  const phone = normalizeIndianPhone(phoneInput);
  const code = typeof codeInput === "string" ? codeInput.trim() : "";
  const name = typeof nameInput === "string" ? nameInput.trim().slice(0, 80) : "";
  if (!phone || !/^\d{6}$/.test(code) || !name) {
    return { ok: false as const, status: 400, error: "Enter your name, mobile number and 6-digit OTP." };
  }

  const challenges = await sql.query<{ id: string; otp_hash: string; attempts: number; expires_at: string }>(
    "select id, otp_hash, attempts, expires_at from native_otp_challenges where phone = $1 and consumed_at is null order by created_at desc limit 1",
    [phone],
  );
  const challenge = challenges[0];
  if (!challenge || new Date(challenge.expires_at).getTime() <= Date.now()) {
    return { ok: false as const, status: 400, error: "OTP expired. Request a new code." };
  }
  if (Number(challenge.attempts) >= OTP_MAX_ATTEMPTS) {
    return { ok: false as const, status: 429, error: "Too many incorrect attempts. Request a new OTP." };
  }
  if (!challenge.otp_hash.startsWith(DIOTP_CHALLENGE_PREFIX)) {
    return { ok: false as const, status: 400, error: "That OTP challenge is no longer valid. Request a new code." };
  }
  const requestId = challenge.otp_hash.slice(DIOTP_CHALLENGE_PREFIX.length).trim();
  if (!requestId) {
    return { ok: false as const, status: 400, error: "That OTP challenge is no longer valid. Request a new code." };
  }

  const verification = await verifyDiotpOtp(requestId, code);
  if (!verification.ok) {
    if (verification.outcome === "invalid_code") {
      await sql.query(
        "update native_otp_challenges set attempts = attempts + 1 where id = $1 and consumed_at is null and attempts < $2",
        [challenge.id, OTP_MAX_ATTEMPTS],
      );
    } else if (verification.outcome === "too_many_attempts") {
      await sql.query(
        "update native_otp_challenges set attempts = $2 where id = $1 and consumed_at is null",
        [challenge.id, OTP_MAX_ATTEMPTS],
      );
    } else if (verification.outcome === "expired" || verification.outcome === "already_used") {
      await sql.query(
        "update native_otp_challenges set consumed_at = now() where id = $1 and consumed_at is null",
        [challenge.id],
      );
    }
    return { ok: false as const, status: verification.status, error: verification.error };
  }

  // Consume exactly once, even if duplicate verification requests race.
  const consumed = await sql.query<{ phone: string }>(
    "update native_otp_challenges set consumed_at = now() where id = $1 and consumed_at is null and expires_at > now() and attempts < $2 and otp_hash = $3 returning phone",
    [challenge.id, OTP_MAX_ATTEMPTS, challenge.otp_hash],
  );
  if (!consumed[0]) {
    return { ok: false as const, status: 400, error: "OTP has expired or was already used. Request a new code." };
  }

  const rows = await sql.query<{ id: string; phone: string; name: string }>(
    "insert into native_customers (id, phone, name) values ($1, $2, $3) on conflict (phone) do update set name = excluded.name, verified_at = now(), updated_at = now() returning id, phone, name",
    [randomUUID(), phone, name],
  );
  const customer = rows[0];
  if (!customer) throw new Error("customer_upsert_failed");

  const token = randomBytes(32).toString("base64url");
  await sql.query(
    "insert into native_customer_sessions (token_hash, customer_id, expires_at) values ($1, $2, now() + interval '30 days')",
    [sessionDigest(token), customer.id],
  );
  return { ok: true as const, token, customer, expiresInSeconds: SESSION_DAYS * 86400 };
}

export async function verifyCustomerOtp(phoneInput: unknown, codeInput: unknown, nameInput: unknown) {
  requirePersistentDatabase();
  const sql = await getSql();
  return verifyCustomerOtpWithSql(sql, phoneInput, codeInput, nameInput);
}

export async function getCustomerSessionWithSql(sql: Sql, request: Request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{30,}$/.test(token)) return null;
  const rows = await sql.query<{ id: string; phone: string; name: string }>(
    `select c.id, c.phone, c.name
       from native_customer_sessions s
       join native_customers c on c.id = s.customer_id
      where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()
      limit 1`,
    [sessionDigest(token)],
  );
  if (!rows[0]) return null;
  await sql.query(
    "update native_customer_sessions set last_seen_at = now() where token_hash = $1",
    [sessionDigest(token)],
  );
  return rows[0];
}

export async function getCustomerSession(request: Request) {
  requirePersistentDatabase();
  const sql = await getSql();
  return getCustomerSessionWithSql(sql, request);
}

export async function revokeCustomerSessionWithSql(sql: Sql, request: Request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{30,}$/.test(token)) return;
  await sql.query(
    "update native_customer_sessions set revoked_at = now() where token_hash = $1 and revoked_at is null",
    [sessionDigest(token)],
  );
}

export async function revokeCustomerSession(request: Request) {
  requirePersistentDatabase();
  const sql = await getSql();
  return revokeCustomerSessionWithSql(sql, request);
}

export function isCustomerAuthConfigured() {
  if (!getDiotpConfig()) return false;
  try {
    getAuthSecret();
    return true;
  } catch {
    return false;
  }
}
