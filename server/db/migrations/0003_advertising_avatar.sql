-- Store AI Video — AI Advertising Maker "Create Your Presenter" step.
--
-- Adds the presenter source and advertisement mode to advertising_jobs.
-- Existing rows stay valid: ad_mode defaults to 'product_advertisement' and
-- presenter_mode is unknown (null) for adverts created before this step.
-- Row Level Security and the owner-only policy from 0002 are unchanged; the
-- existing table-level grants cover the new columns.

alter table public.advertising_jobs
  add column if not exists ad_mode text not null default 'product_advertisement',
  add column if not exists presenter_mode text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.advertising_jobs'::regclass
       and conname = 'advertising_jobs_ad_mode_check'
  ) then
    alter table public.advertising_jobs
      add constraint advertising_jobs_ad_mode_check
      check (ad_mode in ('product_advertisement', 'general_explanation'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.advertising_jobs'::regclass
       and conname = 'advertising_jobs_presenter_mode_check'
  ) then
    alter table public.advertising_jobs
      add constraint advertising_jobs_presenter_mode_check
      check (presenter_mode is null or presenter_mode in ('myself', 'someone_else'));
  end if;
end $$;

-- Re-assert the owner-only protections (idempotent) so a partially applied
-- migration can never leave the table without RLS.
alter table public.advertising_jobs enable row level security;

revoke all on public.advertising_jobs from anon;
grant select, insert, update, delete on public.advertising_jobs to authenticated;
