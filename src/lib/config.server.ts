import { dbSource } from "./db";

export function readEnv(name: string): string | undefined {
  if (typeof process === "undefined") return undefined;
  const value = process.env[name]?.trim();
  return value || undefined;
}

export function isProductionRuntime(): boolean {
  return readEnv("NODE_ENV") === "production" || readEnv("VERCEL") === "1";
}

export type DiotpConfig = {
  provider: "diotp";
  apiKey: string;
};

export type TwoFactorStatusConfig = {
  apiKey: string;
  statusTemplateId: string;
};

export type RazorpayConfig = {
  keyId: string;
  keySecret: string;
  webhookSecret?: string;
};

export function getAuthSecret(): string {
  const value = readEnv("NATIVE_AUTH_SECRET");
  if (!value || value.length < 32) {
    throw new Error("native_auth_not_configured");
  }
  return value;
}

export function getOperationsApiKey(): string | undefined {
  return readEnv("NATIVE_OPS_API_KEY");
}

export function getSuperAdminApiKey(): string | undefined {
  return readEnv("NATIVE_SUPERADMIN_API_KEY");
}

export function getSmsProvider(): "diotp" | "invalid" {
  const raw = readEnv("SMS_PROVIDER");
  if (!raw) return "diotp";
  return raw.toLowerCase() === "diotp" ? "diotp" : "invalid";
}

export function getDiotpConfig(): DiotpConfig | null {
  if (getSmsProvider() !== "diotp") return null;
  const apiKey = readEnv("DIOTP_API_KEY");
  if (!apiKey) return null;
  return { provider: "diotp", apiKey };
}

/**
 * Independent conditional transactional order-status SMS configuration.
 * Login OTP uses DiOTP (DIOTP_API_KEY); transactional order-status alerts
 * remain explicitly disabled (not_configured) unless both TWOFACTOR_API_KEY
 * and TWOFACTOR_STATUS_TEMPLATE_ID are configured.
 */
export function getTwoFactorStatusConfig(): TwoFactorStatusConfig | null {
  const apiKey = readEnv("TWOFACTOR_API_KEY");
  const statusTemplateId = readEnv("TWOFACTOR_STATUS_TEMPLATE_ID");
  if (!apiKey || !statusTemplateId) return null;
  return { apiKey, statusTemplateId };
}

/**
 * Reserved Razorpay configuration. Payment routes remain disabled until
 * server-side order creation, payment signature verification, webhook signature
 * verification, and idempotent event handling pass live verification.
 */
export function getReservedRazorpayConfig(): RazorpayConfig | null {
  const keyId = readEnv("RAZORPAY_KEY_ID");
  const keySecret = readEnv("RAZORPAY_KEY_SECRET");
  const webhookSecret = readEnv("RAZORPAY_WEBHOOK_SECRET");
  if (!keyId || !keySecret) return null;
  return { keyId, keySecret, webhookSecret };
}

export type ConfigHealth = {
  persistentDatabaseReady: boolean;
  authSecretConfigured: boolean;
  opsAuthConfigured: boolean;
  superAdminAuthConfigured: boolean;
  smsProvider: "diotp" | "invalid";
  otpConfigured: boolean;
  orderStatusSmsConfigured: boolean;
  razorpayConfigured: boolean;
  razorpayWebhookConfigured: boolean;
  onlinePaymentsEnabled: boolean;
  warnings: string[];
};

export function getConfigHealth(): ConfigHealth {
  const persistentDatabaseReady = dbSource === "neon";
  const authSecret = readEnv("NATIVE_AUTH_SECRET");
  const authSecretConfigured = Boolean(authSecret && authSecret.length >= 32);
  const opsAuthConfigured = Boolean(getOperationsApiKey());
  const superAdminAuthConfigured = Boolean(getSuperAdminApiKey());
  const rawSmsProvider = readEnv("SMS_PROVIDER");
  const smsProvider = getSmsProvider();
  const otpConfigured = Boolean(getDiotpConfig() && authSecretConfigured);
  const orderStatusSmsConfigured = Boolean(getTwoFactorStatusConfig());
  const razorpayConfigured = Boolean(readEnv("RAZORPAY_KEY_ID") && readEnv("RAZORPAY_KEY_SECRET"));
  const razorpayWebhookConfigured = Boolean(readEnv("RAZORPAY_WEBHOOK_SECRET"));

  const warnings: string[] = [];
  if (!persistentDatabaseReady) {
    warnings.push("DATABASE_URL is not configured.");
  }
  if (!authSecretConfigured) {
    warnings.push("NATIVE_AUTH_SECRET must be at least 32 characters.");
  }
  if (!opsAuthConfigured) {
    warnings.push("NATIVE_OPS_API_KEY is not configured.");
  }
  if (!superAdminAuthConfigured) {
    warnings.push("NATIVE_SUPERADMIN_API_KEY is not configured.");
  }
  if (smsProvider !== "diotp") {
    warnings.push("SMS_PROVIDER must be set to diotp.");
  } else if (!rawSmsProvider) {
    warnings.push("SMS_PROVIDER is not explicitly set; defaulting to diotp.");
  }
  if (!getDiotpConfig()) {
    warnings.push("DiOTP credentials (DIOTP_API_KEY) are incomplete.");
  }

  return {
    persistentDatabaseReady,
    authSecretConfigured,
    opsAuthConfigured,
    superAdminAuthConfigured,
    smsProvider,
    otpConfigured,
    orderStatusSmsConfigured,
    razorpayConfigured,
    razorpayWebhookConfigured,
    onlinePaymentsEnabled: Boolean(getReservedRazorpayConfig()?.keyId.startsWith("rzp_live_") && razorpayWebhookConfigured),
    warnings,
  };
}

const globalConfigState = globalThis as typeof globalThis & {
  __spencersStartupConfigLogged__?: boolean;
};

export function logProductionConfigWarningsOnce(): void {
  if (!isProductionRuntime() || globalConfigState.__spencersStartupConfigLogged__) return;
  globalConfigState.__spencersStartupConfigLogged__ = true;
  const health = getConfigHealth();
  if (health.warnings.length > 0) {
    console.warn("[spencers-config] Incomplete production configuration:", health.warnings.join(" "));
  }
}

logProductionConfigWarningsOnce();
