-- Store AI Video — initial Supabase PostgreSQL schema.
--
-- Apply this once per project. Either paste it into the Supabase SQL editor, or
-- run `npm run db:migrate` with SUPABASE_DB_URL set (the runner records applied
-- versions in public.schema_migrations, so re-running is safe).
--
-- Security model
--   * The Node server connects with the database owner role and enforces
--     ownership in every query (id + user_id).
--   * Row Level Security is enabled on every table so a browser holding the
--     anon/user key can never read another customer's row, even if a query is
--     written wrongly.
--   * Column grants keep wallet balances and password hashes out of reach of
--     the client: `authenticated` may only read profiles and update full_name.
--   * Session rows are never readable by clients at all (token hashes are
--     server-side only).

create extension if not exists pgcrypto;

-- ── accounts ────────────────────────────────────────────────────────────────
create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text not null check (char_length(full_name) between 2 and 60),
  password_hash text not null,
  wallet_balance_kobo bigint not null default 0 check (wallet_balance_kobo >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists profiles_email_key on public.profiles (lower(email));

-- ── sessions (server-side cookie sessions) ──────────────────────────────────
create table if not exists public.sessions (
  token_hash text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists sessions_user_idx on public.sessions (user_id);
create index if not exists sessions_expiry_idx on public.sessions (expires_at);

-- ── stored files (Cloudflare R2 objects) ────────────────────────────────────
create table if not exists public.media_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('source_image', 'video')),
  storage_provider text not null default 'r2' check (storage_provider in ('r2', 'local')),
  storage_key text not null unique,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  original_name text,
  generation_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists media_files_user_idx on public.media_files (user_id, created_at desc);
create index if not exists media_files_kind_idx on public.media_files (user_id, kind);
create index if not exists media_files_generation_idx on public.media_files (generation_id);

-- ── generation jobs ─────────────────────────────────────────────────────────
create table if not exists public.generations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  prompt text not null check (char_length(prompt) between 8 and 1200),
  model_id text not null,
  model_name text not null,
  duration_seconds integer not null check (duration_seconds in (5, 8, 9, 10)),
  aspect_ratio text not null check (aspect_ratio in ('16:9', '9:16', '1:1')),
  status text not null default 'awaiting_provider'
    check (status in ('awaiting_provider', 'queued', 'processing', 'completed', 'failed')),
  estimated_cost_kobo bigint not null default 0 check (estimated_cost_kobo >= 0),
  image_name text,
  source_file_id uuid references public.media_files (id) on delete set null,
  video_file_id uuid references public.media_files (id) on delete set null,
  video_url text,
  provider_task_id text,
  provider_id text,
  provider_name text,
  provider_model text,
  provider_status text,
  progress integer check (progress is null or (progress between 0 and 100)),
  failure text,
  failure_code text,
  message text,
  submitted_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists generations_user_idx on public.generations (user_id, created_at desc);
create index if not exists generations_status_idx on public.generations (user_id, status);

-- media_files.generation_id -> generations(id); added after both tables exist.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'media_files_generation_fkey'
  ) then
    alter table public.media_files
      add constraint media_files_generation_fkey
      foreign key (generation_id) references public.generations (id) on delete set null;
  end if;
end $$;

-- ── wallet ledger ───────────────────────────────────────────────────────────
create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('topup', 'charge', 'refund', 'adjustment')),
  amount_kobo bigint not null,
  status text not null check (status in ('pending', 'succeeded', 'failed')),
  reference text not null unique,
  description text,
  created_at timestamptz not null default now()
);

create index if not exists wallet_transactions_user_idx
  on public.wallet_transactions (user_id, created_at desc);

-- ── migration bookkeeping ───────────────────────────────────────────────────
create table if not exists public.schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);

-- ── updated_at maintenance ──────────────────────────────────────────────────
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists generations_set_updated_at on public.generations;
create trigger generations_set_updated_at
  before update on public.generations
  for each row execute function public.set_updated_at();

-- ── Row Level Security ──────────────────────────────────────────────────────
alter table public.profiles enable row level security;
alter table public.sessions enable row level security;
alter table public.media_files enable row level security;
alter table public.generations enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.schema_migrations enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists generations_own_rows on public.generations;
create policy generations_own_rows on public.generations
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists media_files_own_rows on public.media_files;
create policy media_files_own_rows on public.media_files
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists wallet_transactions_select_own on public.wallet_transactions;
create policy wallet_transactions_select_own on public.wallet_transactions
  for select to authenticated
  using (user_id = auth.uid());

-- sessions and schema_migrations deliberately have no client policy: only the
-- server (table owner) can read them.

-- ── column-level grants ─────────────────────────────────────────────────────
revoke all on public.profiles from anon;
revoke all on public.sessions from anon;
revoke all on public.media_files from anon;
revoke all on public.generations from anon;
revoke all on public.wallet_transactions from anon;
revoke all on public.schema_migrations from anon;

grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;

grant select, insert, update, delete on public.generations to authenticated;
grant select, insert, delete on public.media_files to authenticated;
grant select on public.wallet_transactions to authenticated;
