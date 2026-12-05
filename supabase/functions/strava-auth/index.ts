// strava-auth: connects a person's Strava account.
//  POST {action:"start"} with the app's sign-in token -> returns the Strava authorize URL.
//  GET  ?code=...&state=... (Strava redirects here)  -> stores tokens, copies recent activities, returns to the app.
// Deploy with JWT verification off (Strava's redirect carries no app token); POST checks the token itself.
import { admin, backfill, cors, env, exchangeCode, json, userFromRequest } from "../_shared/strava.ts";

const SCOPES = "read,activity:read_all,activity:write";
const BACKFILL_DAYS = 120;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const db = admin();
  const url = new URL(req.url);
  const appUrl = env("APP_URL").replace(/\/?$/, "/");
  const back = (status: string) => Response.redirect(`${appUrl}#/me?strava=${encodeURIComponent(status)}`, 302);

  try {
    if (req.method === "POST") {
      const userId = await userFromRequest(req);
      if (!userId) return json({ error: "Sign in first." }, 401);
      const nonce = crypto.randomUUID();
      await db.from("oauth_states").delete().lt("created_at", new Date(Date.now() - 3600e3).toISOString());
      const { error } = await db.from("oauth_states").insert({ nonce, user_id: userId });
      if (error) throw error;
      const redirect = `${env("SUPABASE_URL")}/functions/v1/strava-auth`;
      const authUrl = "https://www.strava.com/oauth/authorize?" + new URLSearchParams({
        client_id: env("STRAVA_CLIENT_ID"), redirect_uri: redirect, response_type: "code",
        approval_prompt: "auto", scope: SCOPES, state: nonce,
      });
      return json({ url: authUrl });
    }

    // GET: back from Strava
    if (url.searchParams.get("error")) return back("denied");
    const code = url.searchParams.get("code"), state = url.searchParams.get("state");
    if (!code || !state) return back("error");
    const { data: st } = await db.from("oauth_states").select("user_id, created_at").eq("nonce", state).maybeSingle();
    await db.from("oauth_states").delete().eq("nonce", state);
    if (!st || Date.now() - new Date(st.created_at).getTime() > 3600e3) return back("expired");

    const granted = url.searchParams.get("scope") || "";
    const t = await exchangeCode(code);
    const userId = st.user_id as string;
    const a = t.athlete || {};

    // One Strava account per app person.
    await db.from("strava_links").delete().eq("athlete_id", a.id).neq("user_id", userId);
    await db.from("strava_links").upsert({
      user_id: userId, athlete_id: a.id,
      athlete_name: [a.firstname, a.lastname].filter(Boolean).join(" ").slice(0, 80) || null,
      connected_at: new Date().toISOString(),
    });
    await db.from("strava_tokens").upsert({
      user_id: userId, access_token: t.access_token, refresh_token: t.refresh_token,
      expires_at: t.expires_at, scope: granted,
    });

    await backfill(db, userId, Math.floor(Date.now() / 1000) - BACKFILL_DAYS * 86400);
    return back(granted.includes("activity:write") ? "ok" : "readonly");
  } catch (e) {
    console.error(e);
    return req.method === "POST" ? json({ error: String((e as Error).message || e) }, 500) : back("error");
  }
});
