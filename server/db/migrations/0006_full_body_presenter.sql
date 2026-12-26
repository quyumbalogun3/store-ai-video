-- Store AI Video — Full-Body Presenter Phase 1.
--
-- This is a separate job domain for the HeyGen Avatar 6 Turbo 1080p presenter
-- workflow. It intentionally does not alter generations, advertising_jobs,
-- wallet prices, payment settings or any existing provider integration.
--
-- Wallet safety:
--   * a reservation is a temporary hold only (wallet_status = 'reserved');
--   * capture happens only after a real, verified completed video;
--   * failed/released jobs are refunded and marked 'released';
--   * mocked Phase 1 jobs stay 'unreserved' and never touch the wallet.

create table if not exists public.full_body_presenter_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) <= 160),
  provider_id text not null default 'heygen-avatar-6',
  provider_name text not null default 'HeyGen',
  provider_model text not null default 'HeyGen Avatar 6 Turbo 1080p',
  engine_model_id text not null default 'heygen-avatar-6-turbo',
  resolution text not null default '1080p' check (resolution in ('1080p', '2k')),
  status text not null default 'awaiting_provider'
    check (status in ('awaiting_provider', 'queued', 'processing', 'completed', 'failed', 'released')),
  character_file_id uuid references public.media_files (id) on delete set null,
  script text not null check (char_length(script) between 10 and 60000),
  voice_id text not null,
  voice_name text,
  language text not null default 'en',
  speaking_style text,
  motion_prompt text not null check (char_length(motion_prompt) between 4 and 1200),
  motion_expressiveness text not null default 'default'
    check (motion_expressiveness in ('default', 'less')),
  estimated_seconds integer not null check (estimated_seconds between 1 and 600),
  duration_seconds integer check (duration_seconds between 1 and 600),
  estimated_cost_kobo bigint not null default 0 check (estimated_cost_kobo >= 0),
  is_mock boolean not null default false,
  provider_job_id text,
  provider_status text,
  audio_file_id uuid references public.media_files (id) on delete set null,
  video_file_id uuid references public.media_files (id) on delete set null,
  video_url text,
  thumbnail_url text,
  message text,
  failure text,
  failure_code text,
  last_provider_error text,
  wallet_status text not null default 'unreserved'
    check (wallet_status in ('unreserved', 'reserved', 'captured', 'released')),
  reservation_reference text unique,
  reserved_amount_kobo bigint not null default 0 check (reserved_amount_kobo >= 0),
  captured_amount_kobo bigint not null default 0 check (captured_amount_kobo >= 0),
  release_reference text unique,
  reserved_at timestamptz,
  captured_at timestamptz,
  released_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists full_body_presenter_jobs_idempotency_uidx
  on public.full_body_presenter_jobs (user_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists full_body_presenter_jobs_user_idx
  on public.full_body_presenter_jobs (user_id, created_at desc);

create index if not exists full_body_presenter_jobs_status_idx
  on public.full_body_presenter_jobs (user_id, status);

create index if not exists full_body_presenter_jobs_character_file_idx
  on public.full_body_presenter_jobs (character_file_id);

create index if not exists full_body_presenter_jobs_video_file_idx
  on public.full_body_presenter_jobs (video_file_id);

drop trigger if exists full_body_presenter_jobs_set_updated_at on public.full_body_presenter_jobs;
create trigger full_body_presenter_jobs_set_updated_at
  before update on public.full_body_presenter_jobs
  for each row execute function public.set_updated_at();

-- Owner-only access. The Node server connects as the schema owner and scopes
-- every query by (id, user_id); browser clients can only touch their own rows.
alter table public.full_body_presenter_jobs enable row level security;

revoke all on public.full_body_presenter_jobs from anon;
revoke all on public.full_body_presenter_jobs from authenticated;
grant select, insert, update, delete on public.full_body_presenter_jobs to authenticated;

drop policy if exists full_body_presenter_jobs_select_own on public.full_body_presenter_jobs;
create policy full_body_presenter_jobs_select_own
  on public.full_body_presenter_jobs for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists full_body_presenter_jobs_insert_own on public.full_body_presenter_jobs;
create policy full_body_presenter_jobs_insert_own
  on public.full_body_presenter_jobs for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists full_body_presenter_jobs_update_own on public.full_body_presenter_jobs;
create policy full_body_presenter_jobs_update_own
  on public.full_body_presenter_jobs for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists full_body_presenter_jobs_delete_own on public.full_body_presenter_jobs;
create policy full_body_presenter_jobs_delete_own
  on public.full_body_presenter_jobs for delete
  to authenticated
  using (auth.uid() = user_id);
