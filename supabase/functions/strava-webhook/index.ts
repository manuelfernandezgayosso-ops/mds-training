// strava-webhook: Strava calls this when an activity is created, changed or deleted,
// or when someone disconnects the app in their Strava settings.
//  GET  -> subscription check (echoes hub.challenge when hub.verify_token matches STRAVA_VERIFY_TOKEN)
//  POST -> event; must answer quickly, so the work runs after the reply.
// Deploy with JWT verification off.
import { accessTokenFor, admin, env, json, stravaFetch, toRow } from "../_shared/strava.ts";

async function handle(ev: Record<string, any>) {
  const db = admin();
  const { data: link } = await db.from("strava_links").select("user_id").eq("athlete_id", ev.owner_id).maybeSingle();
  if (!link) return;
  const userId = link.user_id as string;

  if (ev.object_type === "athlete") {
    if (ev.updates && String(ev.updates.authorized) === "false") {
      await db.from("strava_tokens").delete().eq("user_id", userId);
      await db.from("strava_links").delete().eq("user_id", userId);
    }
    return;
  }
  if (ev.object_type !== "activity") return;

  if (ev.aspect_type === "delete") {
    await db.from("activities").update({ deleted_in_strava: true, updated_at: new Date().toISOString() }).eq("strava_id", ev.object_id);
    return;
  }
  const token = await accessTokenFor(db, userId);
  const a = await stravaFetch(token, `/activities/${ev.object_id}`);
  const { error } = await db.from("activities").upsert(toRow(userId, a), { onConflict: "strava_id" });
  if (error) throw error;
  await db.from("strava_links").update({ last_sync_at: new Date().toISOString() }).eq("user_id", userId);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    if (url.searchParams.get("hub.mode") === "subscribe" &&
        url.searchParams.get("hub.verify_token") === env("STRAVA_VERIFY_TOKEN")) {
      return json({ "hub.challenge": url.searchParams.get("hub.challenge") });
    }
    return json({ error: "forbidden" }, 403);
  }
  if (req.method !== "POST") return json({ error: "method" }, 405);

  let ev: Record<string, any>;
  try { ev = await req.json(); } catch { return json({ ok: true }); }
  // Only accept events for our own subscription.
  const expected = Deno.env.get("STRAVA_SUBSCRIPTION_ID");
  if (expected && String(ev.subscription_id) !== expected) return json({ ok: true });

  const work = handle(ev).catch((e) => console.error("webhook", e));
  // @ts-ignore EdgeRuntime exists on Supabase
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
  return json({ ok: true });
});
