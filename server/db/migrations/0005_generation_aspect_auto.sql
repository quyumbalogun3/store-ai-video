-- Store AI Video — allow InfiniteTalk Fast generations to store 'auto' as the
-- aspect ratio (the uploaded source image decides the framing).
--
-- 0001 created generations.aspect_ratio with only the fixed ratios used by the
-- legacy cards. The main generator does not ask for a ratio, so the insert was
-- rejected after the provider had already accepted the job. Widen the check
-- without changing any existing rows or the RLS owner policies.

do $$
declare
  con record;
begin
  for con in
    select conname
      from pg_constraint
     where conrelid = 'public.generations'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%aspect_ratio%'
  loop
    execute format('alter table public.generations drop constraint %I', con.conname);
  end loop;
  alter table public.generations
    add constraint generations_aspect_ratio_check
    check (aspect_ratio in ('auto', '16:9', '9:16', '1:1'));
end $$;
