-- ============================================================================
-- The public API (/api/v1): personal access tokens and idempotency keys.
--
-- A token belongs to a user and acts as them: each request mints a short
-- token for that user, so row-level security decides what it can see and
-- change, as in the app. Only the token's SHA-256 hash is kept; the token
-- itself is shown once. Scopes: read (GET) and write (everything else).
-- Looking a token up happens before anyone is signed in, so it's done by
-- the server (service role); a user manages their own tokens.
--
-- Idempotency keys: a POST sent again with the same Idempotency-Key gets
-- the first answer back instead of doing it twice. Server only.
-- ============================================================================

create table user_api_tokens (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  name          varchar(100) not null check (length(trim(name)) > 0),
  token_hash    char(64) not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- The first characters, to tell tokens apart ("foqb_pat_AbCd…").
  token_prefix  varchar(20) not null,
  scopes        text[] not null check (scopes <@ array['read', 'write'] and cardinality(scopes) > 0),
  expires_at    timestamptz,
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index idx_user_api_tokens_user on user_api_tokens (user_id);

alter table user_api_tokens enable row level security;

create policy "Users see their own API tokens" on user_api_tokens
  for select using (user_id = auth.uid());
create policy "Users make their own API tokens" on user_api_tokens
  for insert with check (user_id = auth.uid() and revoked_at is null and last_used_at is null);
-- Revoking is the only change: everything else stays as it was made.
create policy "Users revoke their own API tokens" on user_api_tokens
  for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "Require MFA when enrolled" on user_api_tokens as restrictive to authenticated
  using ((select mfa_satisfied())) with check ((select mfa_satisfied()));

create or replace function guard_api_token_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- The server (no signed-in user) records use; a user can only revoke.
  if auth.uid() is null then
    return new;
  end if;
  if new.name is distinct from old.name or new.token_hash is distinct from old.token_hash
     or new.scopes is distinct from old.scopes or new.expires_at is distinct from old.expires_at
     or new.last_used_at is distinct from old.last_used_at or new.created_at is distinct from old.created_at
     or new.user_id is distinct from old.user_id or new.token_prefix is distinct from old.token_prefix
     or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then
    raise exception 'An API token can only be revoked';
  end if;
  return new;
end;
$$;

create trigger trg_guard_api_token_update before update on user_api_tokens
  for each row execute function guard_api_token_update();

create table api_idempotency_keys (
  user_id       uuid not null references auth.users (id) on delete cascade,
  key           varchar(255) not null,
  method        varchar(10) not null,
  path          text not null,
  request_hash  char(64) not null,
  status        smallint,
  response      jsonb,
  created_at    timestamptz not null default now(),
  primary key (user_id, key)
);
create index idx_api_idempotency_keys_created on api_idempotency_keys (created_at);

-- No policies: only the server (service role) reads and writes these.
alter table api_idempotency_keys enable row level security;
