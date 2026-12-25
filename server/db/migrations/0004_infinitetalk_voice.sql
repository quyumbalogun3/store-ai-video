-- Store AI Video — main generator becomes InfiniteTalk Fast (WaveSpeed AI)
-- with automatically generated speech (ElevenLabs).
--
-- Adds the generated-audio file kind, widens the generation duration check to
-- the 10-minute audio-driven range (1..600 s), and stores the script, voice,
-- measured audio length and charge/refund amounts on each generation.
-- Row Level Security and the owner-only policies stay exactly as they were.

-- 1. media_files: allow the generated speech track.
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
    check (kind in ('source_image', 'video', 'avatar_image', 'product_image', 'ad_video', 'generated_audio'));
end $$;

-- 2. generations: duration is the measured audio length, 1..600 seconds.
do $$
declare
  con record;
begin
  for con in
    select conname
      from pg_constraint
     where conrelid = 'public.generations'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%duration_seconds%'
  loop
    execute format('alter table public.generations drop constraint %I', con.conname);
  end loop;
  alter table public.generations
    add constraint generations_duration_seconds_check
    check (duration_seconds between 1 and 600);
end $$;

alter table public.generations
  add column if not exists script text,
  add column if not exists voice_file_id uuid references public.media_files (id) on delete set null,
  add column if not exists voice_id text,
  add column if not exists voice_name text,
  add column if not exists language_code text,
  add column if not exists speaking_style text,
  add column if not exists audio_duration_ms integer check (audio_duration_ms is null or audio_duration_ms >= 0),
  add column if not exists audio_characters integer check (audio_characters is null or audio_characters >= 0),
  add column if not exists audio_cost_kobo bigint not null default 0 check (audio_cost_kobo >= 0),
  add column if not exists charged_kobo bigint not null default 0 check (charged_kobo >= 0),
  add column if not exists refunded_kobo bigint not null default 0 check (refunded_kobo >= 0),
  add column if not exists idempotency_key text;

create unique index if not exists generations_user_idempotency_idx
  on public.generations (user_id, idempotency_key)
  where idempotency_key is not null;

-- One unfinished render per customer at a time (duplicate-request protection).
create index if not exists generations_active_idx
  on public.generations (user_id, status)
  where status in ('queued', 'processing');

-- Re-assert the owner-only protections (idempotent).
alter table public.media_files enable row level security;
alter table public.generations enable row level security;

revoke all on public.generations from anon;
revoke all on public.media_files from anon;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'generations' and policyname = 'generations_owner_all'
  ) then
    create policy generations_owner_all on public.generations
      for all using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
end $$;
