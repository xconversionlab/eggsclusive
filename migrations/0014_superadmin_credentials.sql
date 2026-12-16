-- Single owner account, password hash and revocable server-side sessions.
create table if not exists native_superadmin_account (
  singleton boolean primary key default true check (singleton),
  email text not null,
  password_hash text not null,
  used_setup_key_hash text not null,
  updated_at timestamptz not null default now()
);
create table if not exists native_superadmin_sessions (
  token_hash text primary key,
  credential_version text not null,
  expires_at timestamptz not null
);
create table if not exists native_superadmin_auth_limits (
  scope text primary key,
  window_start timestamptz not null,
  attempts integer not null
);
alter table native_superadmin_account enable row level security;
alter table native_superadmin_sessions enable row level security;
alter table native_superadmin_auth_limits enable row level security;
