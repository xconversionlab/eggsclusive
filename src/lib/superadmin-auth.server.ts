import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { getSql, dbSource, type Sql } from "./db";
import { getSuperAdminApiKey } from "./config.server";

const COOKIE = "spencers_superadmin_session";
const DAYS = 14;
type Account = { email: string; password_hash: string; used_setup_key_hash: string };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key)));
}
async function hashPassword(password: string) {
  const salt = randomBytes(32).toString("hex");
  return salt + ":" + (await derive(password, salt)).toString("hex");
}
async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  return equal((await derive(password, salt)).toString("hex"), hash);
}
function token(request: Request) {
  return (request.headers.get("cookie") || "").split(";").map(p => p.trim()).find(p => p.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1) || "";
}
function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return request.headers.get("sec-fetch-site") !== "cross-site" && (!origin || origin === new URL(request.url).origin);
}
function json(body: unknown, status = 200, cookie?: string) {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store, private" });
  if (cookie !== undefined) headers.set("set-cookie", COOKIE + "=" + cookie + "; Path=/api/superadmin; Max-Age=" + (cookie ? DAYS * 86400 : 0) + "; HttpOnly; Secure; SameSite=Strict");
  return new Response(JSON.stringify(body), { status, headers });
}
async function sqlClient() {
  if (dbSource !== "neon") throw new Error("persistent_database_not_configured");
  return getSql();
}
async function account(sql: Sql) {
  return (await sql.query<Account>("select email,password_hash,used_setup_key_hash from native_superadmin_account where singleton=true"))[0];
}
export async function isSuperAdminRequest(request: Request) {
  if (!sameOrigin(request)) return false;
  const value = token(request);
  if (!/^[a-f0-9]{64}$/.test(value)) return false;
  const sql = await sqlClient();
  return (await sql.query("select 1 from native_superadmin_sessions s join native_superadmin_account a on a.singleton=true and a.password_hash=s.credential_version where s.token_hash=$1 and s.expires_at>now()", [digest(value)])).length === 1;
}
async function issueSession(sql: Sql, passwordHash: string) {
  const value = randomBytes(32).toString("hex");
  await sql.query("delete from native_superadmin_sessions where expires_at<=now()");
  const rows = await sql.query("insert into native_superadmin_sessions(token_hash,credential_version,expires_at) select $1,password_hash,now()+interval '14 days' from native_superadmin_account where singleton=true and password_hash=$2 returning token_hash", [digest(value), passwordHash]);
  if (!rows.length) return json({ ok: false, error: "Account changed. Please sign in again." }, 409);
  return json({ ok: true }, 200, value);
}
async function limit(sql: Sql) {
  const rows = await sql.query<{ attempts: number }>(
    "insert into native_superadmin_auth_limits(scope,window_start,attempts) values('login',now(),1) on conflict(scope) do update set attempts=case when native_superadmin_auth_limits.window_start<now()-interval '5 minutes' then 1 else least(native_superadmin_auth_limits.attempts+1,1000) end,window_start=case when native_superadmin_auth_limits.window_start<now()-interval '5 minutes' then now() else native_superadmin_auth_limits.window_start end returning attempts"
  );
  return rows[0].attempts <= 20;
}
export async function superAdminAuthStatus(request: Request) {
  const sql = await sqlClient();
  const existing = await account(sql);
  const key = getSuperAdminApiKey();
  return json({ ok: true, setupRequired: !existing, recoveryAvailable: Boolean(existing && key && !equal(digest(key), existing.used_setup_key_hash)), authenticated: await isSuperAdminRequest(request) });
}
export async function superAdminAuthAction(request: Request, action: string, body: unknown) {
  if (!sameOrigin(request)) return json({ ok: false, error: "Invalid origin." }, 403);
  const sql = await sqlClient();
  if (action === "logout") {
    const value = token(request);
    if (/^[a-f0-9]{64}$/.test(value)) await sql.query("delete from native_superadmin_sessions where token_hash=$1", [digest(value)]);
    return json({ ok: true }, 200, "");
  }
  if (!["login","setup","recover"].includes(action)) return json({ ok: false, error: "Not found." }, 404);
  if (!(await limit(sql))) return json({ ok: false, error: "Too many attempts. Please wait five minutes and try again." }, 429);
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 12 || password.length > 128) return json({ ok: false, error: "Enter a valid email and a password of 12–128 characters." }, 400);
  const existing = await account(sql);
  if (action === "login") {
    if (!existing || existing.email !== email || !(await verifyPassword(password, existing.password_hash))) return json({ ok: false, error: "Incorrect email or password." }, 401);
    return issueSession(sql, existing.password_hash);
  }
  const key = getSuperAdminApiKey();
  const supplied = typeof input.setupKey === "string" ? input.setupKey.trim() : "";
  if (!key || !supplied || !equal(key, supplied)) return json({ ok: false, error: "Incorrect setup key." }, 401);
  const keyHash = digest(key);
  const passwordHash = await hashPassword(password);
  if (action === "setup") {
    if (existing) return json({ ok: false, error: "An account already exists. Sign in instead." }, 409);
    const rows = await sql.query("insert into native_superadmin_account(singleton,email,password_hash,used_setup_key_hash) values(true,$1,$2,$3) on conflict(singleton) do nothing returning singleton", [email, passwordHash, keyHash]);
    if (!rows.length) return json({ ok: false, error: "An account already exists. Sign in instead." }, 409);
  } else {
    if (!existing || existing.email !== email || equal(existing.used_setup_key_hash, keyHash)) return json({ ok: false, error: "Recovery is not available. Contact your administrator." }, 403);
    const rows = await sql.query("update native_superadmin_account set password_hash=$1,used_setup_key_hash=$2,updated_at=now() where singleton=true and email=$3 and used_setup_key_hash=$4 returning singleton", [passwordHash, keyHash, email, existing.used_setup_key_hash]);
    if (!rows.length) return json({ ok: false, error: "Recovery key already used." }, 409);
    await sql.query("delete from native_superadmin_sessions");
  }
  return issueSession(sql, passwordHash);
}
