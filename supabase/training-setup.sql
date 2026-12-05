-- MDS Training: database setup
-- Runs in the SAME Supabase project as Strength Tracker (it reuses its sign-in and the profiles table).
-- Paste this whole file into Supabase > SQL Editor > New query, then click "Run". Safe to run more than once.
-- Run supabase-setup.sql from Strength Tracker first (it creates public.profiles).

-- Per-person plan settings. volume_factor scales every planned distance (1.0 = Manuel's plan).
create table if not exists public.training_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade default auth.uid(),
  volume_factor numeric(3,2) not null default 1.00 check (volume_factor between 0.30 and 1.50),
  easy_pace_s integer check (easy_pace_s between 180 and 1200),        -- seconds per km
  threshold_pace_s integer check (threshold_pace_s between 150 and 900),
  mds_distance smallint check (mds_distance in (70, 100, 120)),
  calibrated_at timestamptz,
  updated_at timestamptz not null default now()
);

-- One row per person per planned session they logged.
create table if not exists public.session_logs (
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  session_id text not null check (char_length(session_id) <= 40),
  status text check (status in ('done', 'swapped', 'skipped')),
  km numeric(6,2) check (km >= 0 and km <= 300),
  minutes smallint check (minutes >= 0 and minutes <= 1440),
  rpe smallint check (rpe between 1 and 10),
  note text check (char_length(note) <= 300),
  strava_activity_id bigint,
  updated_at timestamptz not null default now(),
  primary key (user_id, session_id)
);

-- Benchmarks and race results.
create table if not exists public.test_results (
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  test_id text not null check (char_length(test_id) <= 40),
  result text check (char_length(result) <= 40),
  done_on date,
  updated_at timestamptz not null default now(),
  primary key (user_id, test_id)
);

-- Kit checklist: ticks and custom items per person.
create table if not exists public.kit_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  item_key text not null check (char_length(item_key) <= 160),   -- built-in item key, or 'custom:<uuid>'
  label text check (char_length(label) <= 120),                  -- only for custom items
  grp text check (char_length(grp) <= 60),
  checked boolean not null default false,
  removed boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (user_id, item_key)
);

-- Activities: copied from Strava by the server functions, or added in the app.
create table if not exists public.activities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  strava_id bigint unique,
  name text,
  sport_type text,
  start_local timestamp,
  distance_m numeric(10,1),
  moving_s integer,
  elapsed_s integer,
  elev_gain_m numeric(8,1),
  avg_hr numeric(5,1),
  trainer boolean default false,
  description text,
  source text not null default 'strava' check (source in ('strava', 'app')),
  deleted_in_strava boolean not null default false,
  hidden_in_app boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists activities_user_idx on public.activities (user_id, start_local desc);

-- Who has connected Strava (readable by the group). Tokens live in strava_tokens, which nobody can read from the app.
create table if not exists public.strava_links (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  athlete_id bigint unique not null,
  athlete_name text,
  connected_at timestamptz not null default now(),
  last_sync_at timestamptz
);
create table if not exists public.strava_tokens (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  access_token text not null,
  refresh_token text not null,
  expires_at bigint not null,
  scope text
);
create table if not exists public.oauth_states (
  nonce text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Security: same model as Strength Tracker. Signed-in members see everyone's training;
-- you can only change your own rows. Strava tokens and sign-in states are server-only.
alter table public.training_settings enable row level security;
alter table public.session_logs      enable row level security;
alter table public.test_results      enable row level security;
alter table public.kit_items         enable row level security;
alter table public.activities        enable row level security;
alter table public.strava_links      enable row level security;
alter table public.strava_tokens     enable row level security;
alter table public.oauth_states      enable row level security;

do $$
declare t text;
begin
  foreach t in array array['training_settings','session_logs','test_results','kit_items'] loop
    execute format('drop policy if exists "%1$s read" on public.%1$s', t);
    execute format('drop policy if exists "%1$s insert" on public.%1$s', t);
    execute format('drop policy if exists "%1$s update" on public.%1$s', t);
    execute format('drop policy if exists "%1$s delete" on public.%1$s', t);
    execute format('create policy "%1$s read" on public.%1$s for select to authenticated using (true)', t);
    execute format('create policy "%1$s insert" on public.%1$s for insert to authenticated with check (user_id = auth.uid())', t);
    execute format('create policy "%1$s update" on public.%1$s for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    execute format('create policy "%1$s delete" on public.%1$s for delete to authenticated using (user_id = auth.uid())', t);
  end loop;
end $$;

-- Activities: everyone reads; you may hide your own in the app or edit app-only fields.
-- Creating and editing activities that live in Strava goes through the strava-api function.
drop policy if exists "activities read"   on public.activities;
drop policy if exists "activities update" on public.activities;
create policy "activities read"   on public.activities for select to authenticated using (true);
create policy "activities update" on public.activities for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "strava_links read" on public.strava_links;
create policy "strava_links read" on public.strava_links for select to authenticated using (true);
-- strava_tokens and oauth_states: no policies, so only the server functions (service role) can touch them.

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.training_settings, public.session_logs, public.test_results, public.kit_items to authenticated;
grant select, update (hidden_in_app) on public.activities to authenticated;
grant select on public.strava_links to authenticated;
revoke all on public.training_settings, public.session_logs, public.test_results, public.kit_items,
              public.activities, public.strava_links, public.strava_tokens, public.oauth_states from anon;
revoke all on public.strava_tokens, public.oauth_states from authenticated;
