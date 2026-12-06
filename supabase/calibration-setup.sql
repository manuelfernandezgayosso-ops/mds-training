-- MDS Training: monthly calibration (run once, after training-setup.sql). Safe to run more than once.
-- Paste into Supabase > SQL Editor > New query > Run.

-- More from each Strava activity: max heart rate and power (for max HR, LTHR and bike FTP estimates).
alter table public.activities add column if not exists max_hr numeric(5,1);
alter table public.activities add column if not exists avg_watts numeric(6,1);
alter table public.activities add column if not exists weighted_watts numeric(6,1);

-- Heart-rate values each person can enter (they override estimates), and the latest zones for Today and Overview.
alter table public.training_settings add column if not exists max_hr smallint check (max_hr between 120 and 230);
alter table public.training_settings add column if not exists lthr smallint check (lthr between 100 and 220);
alter table public.training_settings add column if not exists resting_hr smallint check (resting_hr between 30 and 100);
alter table public.training_settings add column if not exists zones jsonb;

-- One saved calibration per person per day: the history of zones, readiness and the inputs used.
create table if not exists public.calibrations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  taken_on date not null default current_date,
  source text not null default 'auto' check (source in ('auto', 'manual')),
  metrics jsonb not null,
  created_at timestamptz not null default now(),
  unique (user_id, taken_on)
);
alter table public.calibrations enable row level security;
drop policy if exists "calibrations read" on public.calibrations;
drop policy if exists "calibrations insert" on public.calibrations;
drop policy if exists "calibrations update" on public.calibrations;
drop policy if exists "calibrations delete" on public.calibrations;
create policy "calibrations read"   on public.calibrations for select to authenticated using (true);
create policy "calibrations insert" on public.calibrations for insert to authenticated with check (user_id = auth.uid());
create policy "calibrations update" on public.calibrations for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "calibrations delete" on public.calibrations for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.calibrations to authenticated;
revoke all on public.calibrations from anon;
