// Shared helpers for the Strava server functions (Supabase Edge Functions, Deno).
// Secrets (set in Supabase > Edge Functions > Secrets, never in the app):
//   STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, STRAVA_VERIFY_TOKEN, APP_URL
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

export const env = (k: string): string => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

export const admin = (): SupabaseClient =>
  createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const API = "https://www.strava.com/api/v3";

// Returns the signed-in app user from the request's Authorization header, or null.
export async function userFromRequest(req: Request): Promise<string | null> {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin().auth.getUser(token);
  if (error || !data.user) return null;
  return data.user.id;
}

export async function exchangeCode(code: string) {
  const r = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("STRAVA_CLIENT_ID"),
      client_secret: env("STRAVA_CLIENT_SECRET"),
      code,
      grant_type: "authorization_code",
    }),
  });
  if (!r.ok) throw new Error(`Strava token exchange failed (${r.status})`);
  return await r.json();
}

// Gives a valid access token for this user, refreshing it when it is about to expire.
export async function accessTokenFor(db: SupabaseClient, userId: string): Promise<string> {
  const { data: t, error } = await db.from("strava_tokens").select("*").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!t) throw new Error("Strava is not connected for this person.");
  if (t.expires_at - 120 > Date.now() / 1000) return t.access_token;
  const r = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("STRAVA_CLIENT_ID"),
      client_secret: env("STRAVA_CLIENT_SECRET"),
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
    }),
  });
  if (!r.ok) throw new Error(`Strava token refresh failed (${r.status}). Reconnect Strava in the app.`);
  const n = await r.json();
  await db.from("strava_tokens").update({
    access_token: n.access_token, refresh_token: n.refresh_token, expires_at: n.expires_at,
  }).eq("user_id", userId);
  return n.access_token;
}

export async function stravaFetch(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(API + path, {
    ...init,
    headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` },
  });
  if (r.status === 429) throw new Error("Strava rate limit reached. Try again in 15 minutes.");
  if (!r.ok) throw new Error(`Strava ${init.method || "GET"} ${path.split("?")[0]} failed (${r.status})`);
  return r.status === 204 ? null : await r.json();
}

// Maps a Strava activity (summary or detailed) to a row of public.activities.
export function toRow(userId: string, a: Record<string, any>) {
  const row: Record<string, unknown> = {
    user_id: userId,
    strava_id: a.id,
    name: a.name ?? null,
    sport_type: a.sport_type ?? a.type ?? null,
    start_local: a.start_date_local ? String(a.start_date_local).replace("Z", "") : null,
    distance_m: a.distance ?? null,
    moving_s: a.moving_time ?? null,
    elapsed_s: a.elapsed_time ?? null,
    elev_gain_m: a.total_elevation_gain ?? null,
    avg_hr: a.average_heartrate ?? null,
    max_hr: a.max_heartrate ?? null,
    avg_watts: a.average_watts ?? null,
    weighted_watts: a.weighted_average_watts ?? null,
    trainer: !!a.trainer,
    deleted_in_strava: false,
    updated_at: new Date().toISOString(),
  };
  // Activity lists from Strava carry no description; only overwrite it when Strava sent one.
  if ("description" in a) row.description = a.description ?? null;
  return row;
}

// Saves activity rows. If the database hasn't had calibration-setup.sql yet, the newer columns don't exist:
// retry without them so syncing keeps working either way.
const NEW_COLS = ["max_hr", "avg_watts", "weighted_watts"];
export async function saveActivities(db: SupabaseClient, rows: Record<string, unknown> | Record<string, unknown>[]) {
  let { error } = await db.from("activities").upsert(rows, { onConflict: "strava_id" });
  if (error && /max_hr|avg_watts|weighted_watts|schema cache|column/i.test(error.message || "")) {
    const strip = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => !NEW_COLS.includes(k)));
    ({ error } = await db.from("activities").upsert(Array.isArray(rows) ? rows.map(strip) : strip(rows), { onConflict: "strava_id" }));
  }
  return { error };
}

// Copies activities since `afterEpoch` (seconds) from Strava into the database.
export async function backfill(db: SupabaseClient, userId: string, afterEpoch: number): Promise<number> {
  const token = await accessTokenFor(db, userId);
  let page = 1, count = 0;
  while (page <= 10) {
    const list = await stravaFetch(token, `/athlete/activities?after=${afterEpoch}&per_page=100&page=${page}`);
    if (!Array.isArray(list) || !list.length) break;
    const rows = list.map((a: Record<string, any>) => toRow(userId, a));
    const { error } = await saveActivities(db, rows);
    if (error) throw error;
    count += rows.length;
    if (list.length < 100) break;
    page++;
  }
  await db.from("strava_links").update({ last_sync_at: new Date().toISOString() }).eq("user_id", userId);
  return count;
}
