// strava-api: actions the app asks for on the signed-in person's behalf.
//  {action:"sync", days?}                -> copy recent activities from Strava
//  {action:"create", ...}                -> create a manual activity in Strava
//  {action:"update", strava_id, ...}     -> change name, sport, description or indoor flag in Strava
//  {action:"disconnect"}                 -> revoke the app's Strava access and forget the tokens
//  {action:"subscribe"}                  -> one-time: register the webhook with Strava
// Strava's API has no delete; deleting stays in the Strava app.
import { accessTokenFor, admin, backfill, cors, env, json, stravaFetch, toRow, userFromRequest } from "../_shared/strava.ts";

const SPORTS = new Set(["Run", "TrailRun", "Walk", "Hike", "Ride", "VirtualRide", "Swim", "WeightTraining",
  "Workout", "Yoga", "Crossfit", "Elliptical", "StairStepper", "Rowing", "NordicSki", "BackcountrySki", "Snowshoe"]);
const clean = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : undefined);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const userId = await userFromRequest(req);
  if (!userId) return json({ error: "Sign in first." }, 401);
  const db = admin();

  try {
    const b = await req.json();
    switch (b.action) {
      case "sync": {
        const days = Math.min(365, Math.max(1, Number(b.days) || 30));
        const n = await backfill(db, userId, Math.floor(Date.now() / 1000) - days * 86400);
        return json({ ok: true, count: n });
      }
      case "create": {
        const name = clean(b.name, 120), sport = clean(b.sport_type, 40), start = clean(b.start_local, 19);
        const elapsed = Math.round(Number(b.elapsed_s));
        if (!name || !sport || !SPORTS.has(sport) || !start || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(start) || !(elapsed > 0))
          return json({ error: "Name, sport, start time and duration are required." }, 400);
        const form = new URLSearchParams({ name, sport_type: sport, start_date_local: start.length === 16 ? start + ":00" : start, elapsed_time: String(elapsed) });
        const dist = Number(b.distance_m);
        if (dist > 0) form.set("distance", String(Math.round(dist)));
        const desc = clean(b.description, 1000);
        if (desc) form.set("description", desc);
        if (b.trainer) form.set("trainer", "1");
        const token = await accessTokenFor(db, userId);
        const a = await stravaFetch(token, "/activities", { method: "POST", body: form,
          headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        const row = { ...toRow(userId, a), source: "app" };
        const { error } = await db.from("activities").upsert(row, { onConflict: "strava_id" });
        if (error) throw error;
        return json({ ok: true, strava_id: a.id });
      }
      case "update": {
        const id = Number(b.strava_id);
        const { data: own } = await db.from("activities").select("user_id").eq("strava_id", id).maybeSingle();
        if (!own || own.user_id !== userId) return json({ error: "You can only edit your own activities." }, 403);
        const body: Record<string, unknown> = {};
        const name = clean(b.name, 120); if (name) body.name = name;
        const sport = clean(b.sport_type, 40); if (sport && SPORTS.has(sport)) body.sport_type = sport;
        if (typeof b.description === "string") body.description = b.description.slice(0, 1000);
        if (typeof b.trainer === "boolean") body.trainer = b.trainer;
        if (!Object.keys(body).length) return json({ error: "Nothing to change." }, 400);
        const token = await accessTokenFor(db, userId);
        const a = await stravaFetch(token, `/activities/${id}`, { method: "PUT", body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" } });
        const { error } = await db.from("activities").upsert(toRow(userId, a), { onConflict: "strava_id" });
        if (error) throw error;
        return json({ ok: true });
      }
      case "disconnect": {
        try {
          const token = await accessTokenFor(db, userId);
          await fetch("https://www.strava.com/oauth/deauthorize", { method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ access_token: token }) });
        } catch (_) { /* already gone */ }
        await db.from("strava_tokens").delete().eq("user_id", userId);
        await db.from("strava_links").delete().eq("user_id", userId);
        return json({ ok: true });
      }
      case "subscribe": {
        const r = await fetch("https://www.strava.com/api/v3/push_subscriptions", { method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: env("STRAVA_CLIENT_ID"), client_secret: env("STRAVA_CLIENT_SECRET"),
            callback_url: `${env("SUPABASE_URL")}/functions/v1/strava-webhook`, verify_token: env("STRAVA_VERIFY_TOKEN"),
          }) });
        const out = await r.json().catch(() => ({}));
        if (r.ok) return json({ ok: true, subscription_id: out.id });
        const detail = JSON.stringify(out.errors || out.message || out);
        return json({ error: /already exists/i.test(detail) ? "Subscription already exists." : `Strava refused the subscription: ${detail}` }, 400);
      }
      default:
        return json({ error: "Unknown action." }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
