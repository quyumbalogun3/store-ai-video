-- Store AI Video — AI Advertising Maker (talking-avatar ads).
--
-- Adds a dedicated, owner-scoped table for advertising jobs. Like every other
-- table in this project, Row Level Security is enabled and a browser session
-- can only see its own rows; the Node server (table owner) always filters by
-- user_id as well.

-- media_files gains image kinds for the advertising inputs and a video kind for
-- the rendered advertisement. Replace the original kind check constraint.
do $$
declare
  con record;
begin
  for con in
    select conname
      from pg_constraint
     where conrelid = 'public.media_files'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.media_files drop constraint %I', con.conname);
  end loop;
  alter table public.media_files
    add constraint media_files_kind_check
    check (kind in ('source_image', 'video', 'avatar_image', 'product_image', 'ad_video'));
end $$;

-- ── advertising jobs ────────────────────────────────────────────────────────
create table if not exists public.advertising_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  ad_prompt text not null,
  script text not null,
  duration_seconds integer not null check (duration_seconds in (15, 30, 60)),
  voice_id text,
  avatar_file_id uuid references public.media_files (id) on delete set null,
  avatar_name text,
  product_file_id uuid references public.media_files (id) on delete set null,
  product_name text,
  status text not null check (status in ('awaiting_provider', 'queued', 'processing', 'completed', 'failed')),
  provider_id text not null default 'heygen',
  provider_name text not null default 'HeyGen',
  provider_model text,
  provider_task_id text,
  provider_status text,
  progress integer,
  video_file_id uuid references public.media_files (id) on delete set null,
  video_url text,
  thumbnail_url text,
  price_kobo bigint,
  failure text,
  failure_code text,
  message text,
  submitted_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists advertising_jobs_user_idx
  on public.advertising_jobs (user_id, created_at desc);
create index if not exists advertising_jobs_status_idx
  on public.advertising_jobs (user_id, status);

drop trigger if exists advertising_jobs_set_updated_at on public.advertising_jobs;
create trigger advertising_jobs_set_updated_at
  before update on public.advertising_jobs
  for each row execute function public.set_updated_at();

-- ── Row Level Security ──────────────────────────────────────────────────────
alter table public.advertising_jobs enable row level security;

drop policy if exists advertising_jobs_own_rows on public.advertising_jobs;
create policy advertising_jobs_own_rows on public.advertising_jobs
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

revoke all on public.advertising_jobs from anon;
grant select, insert, update, delete on public.advertising_jobs to authenticated;
