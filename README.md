# MDS 2027 Training

The training plan and log for MDS 120 Peru 2027 (Nov 27 – Dec 4, 2027), shared by Manuel and his wife.
It runs in the iPhone or iPad browser and can be added to the home screen like a normal app.

It uses the **same sign-in and database as [Strength Tracker](https://github.com/manuelfernandezgayosso-ops/strength-tracker)**,
so lifts logged there count toward the strength sessions here.

## What it does

- **Today:** the day's planned session with full instructions. Mark it Done, Did something else (a different workout instead; counts as completed) or Skipped, and log km, minutes, effort (RPE) and notes.
  If Strava has a matching activity that day it shows it and fills in your numbers with one tap. Countdown to each race.
- **Week:** run km against plan, key sessions done, and every session's status. **Group** shows everyone's week side by side.
- **Overview:** the big picture for both of you. Season timeline and countdown, gaps and flags (missed KEY sessions,
  a sport skipped for 2 weeks, running more than 15% over plan, overdue tests, Strava or plan settings missing),
  what's coming up, a side-by-side table, and per person: weekly run km vs plan, long-run ladder toward the 43 km stage,
  training mix, easy/hard split from RPE, tests and kit progress.
- **Calibration** (More → Calibration): recalibrates each person automatically every 28 days when they open the app,
  from 12 months of Strava (pace, heart rate, max HR, power), test results, RPE and heart-rate values entered on Me.
  It works out threshold pace, LTHR and max HR (each labelled with its source), **80/20 Endurance zones** (Matt Fitzgerald:
  zones 1, 2, X, 3, Y, 4, 5 for run pace, run HR and bike power), **Norwegian sub-threshold targets** (Norwegian singles:
  about 80–87% of max HR, capped under LTHR; short, medium and long rep paces), the intensity split against 80% easy,
  aerobic efficiency, an MDS readiness score, and the **together gap** between both of you with a 12-month trend.
  Paces update automatically; the volume factor moves at most ±0.10 a month and only when you tap Apply.
  Today's run cards show each person's own pace and heart-rate targets.
- **Activity:** your Strava activities, synced automatically. Add a new activity (it's created in Strava) or edit an existing one
  (name, sport, description, indoor). Strava's API can't delete activities, so "Remove from app" only hides it here;
  delete it in Strava and the app drops it automatically.
- **Races:** the four 2027 events and the benchmark tests, with each person's results. Estimated FTP and swim pace are worked out for you.
- **Kit:** the MDS pack and kit checklist. Not the official mandatory list: check it against the 2027 rulebook.
- **Me:** connect or disconnect Strava, and set your plan. Everyone follows the same races and weekly structure.
  Distances and run minutes are scaled by each person's **volume factor** (interval sessions never drop below what the reps need), and the long-run pace uses each person's easy pace.
  **Suggest from my Strava** proposes these from your last 8 weeks of runs.

## How it's built

- Plain HTML, CSS and JavaScript, no build step, hosted on GitHub Pages. Plan data is in `plan.js`.
- Supabase (the Strength Tracker project) for sign-in and data. `supabase/training-setup.sql` creates the tables and security rules:
  signed-in members see everyone's training, and you can only change your own.
- Three Supabase Edge Functions talk to Strava, so Strava keys never reach the phone:
  - `strava-auth`: connects a person's Strava account and copies their last 120 days.
  - `strava-webhook`: Strava calls it when an activity is created, changed or deleted.
  - `strava-api`: sync, add and edit activities, and disconnect.
- `.github/workflows/deploy-functions.yml` deploys the functions whenever they change.

## Setup (one time, about 20–30 minutes)

### 1. Database
Supabase → **SQL Editor** → New query → paste `supabase/training-setup.sql` → **Run**.

### 1b. Calibration (one time)
Supabase → **SQL Editor** → New query → paste `supabase/calibration-setup.sql` → **Run**. It adds max heart rate and power
to activities, heart-rate fields to plan settings, and the `calibrations` table. Then in the app: More → Calibration →
**Load 12 months from Strava** (each person, once).

### 2. Strava API app
1. Go to <https://www.strava.com/settings/api> and create an application.
   - Website: your GitHub Pages address, e.g. `https://manuelfernandezgayosso-ops.github.io/mds-training/`
   - **Authorization Callback Domain:** `jjhwxpbiwgngpgzeujyb.supabase.co`
2. On the same page, upgrade the app's access so it can connect more than one athlete
   (new apps start in "single player mode" with room for one athlete; the upgrade raises it to 10).
3. Keep the page open: you need the **Client ID** and **Client Secret** in the next step. Don't paste the secret anywhere else.

### 3. Secrets for the functions
Supabase → **Edge Functions → Secrets** → add:

| Name | Value |
|---|---|
| `STRAVA_CLIENT_ID` | Client ID from Strava |
| `STRAVA_CLIENT_SECRET` | Client Secret from Strava |
| `STRAVA_VERIFY_TOKEN` | Any long random text you make up |
| `APP_URL` | `https://manuelfernandezgayosso-ops.github.io/mds-training/` |

### 4. Deploy the functions
Either:
- **GitHub Actions (automatic):** in this repo, **Settings → Secrets and variables → Actions**, add `SUPABASE_ACCESS_TOKEN`
  (supabase.com → Account → Access Tokens) and `SUPABASE_PROJECT_REF` = `jjhwxpbiwgngpgzeujyb`. Then **Actions → Deploy Supabase functions → Run workflow**.
- **Or by hand:** install the Supabase CLI and run
  `supabase functions deploy strava-auth --no-verify-jwt` (and the same for `strava-webhook` and `strava-api`).

### 5. Website
GitHub → **Settings → Pages** → deploy from the `main` branch, root folder.

### 6. Connect Strava and turn on automatic sync
1. Open the app, sign in with your Strength Tracker account, go to **Me → Connect Strava** and approve all boxes.
2. Turn on automatic sync once: **Me → Automatic sync setup → Turn on automatic sync**. This registers the app with Strava
   so new, edited and deleted activities arrive by themselves. It's needed once for the whole app, not per person.
3. Your wife: open the same link, **Create account** (or sign in if she uses Strength Tracker), then **Me → Connect Strava**,
   then **Suggest from my Strava → Save plan settings**.

## Adding the next phase

Phase 1 runs Dec 7, 2026 – Jan 31, 2027. At each phase review, new sessions are appended to `plan.js` (bump `?v=` in `index.html`).

## Notes
- Supabase pauses free projects after about a week with no activity. With two people using it daily this shouldn't happen;
  if it does, open the Supabase dashboard and click **Restore**.
- Strava rate limits apply per app; two people syncing is far below them.
