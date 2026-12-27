/* MDS Training: plan, log and Strava sync for MDS 120 Peru 2027.
   Plain JavaScript, no build step. Shares sign-in and database with Strength Tracker. */
(function () {
  "use strict";

  const cfg = window.APP_CONFIG || {};
  const PLAN = window.PLAN;
  const app = document.getElementById("app");
  const topbar = document.getElementById("topbar");
  const tabbar = document.getElementById("tabbar");

  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  const state = { user: null, me: null, profiles: [], settings: {}, links: {}, recovery: false };
  let day = null;          // selected day on Today
  let weekStart = null;    // selected week (Monday)
  let weekMode = "me";
  let ovWho = "both";      // Season view: "both" or a person's id

  // ---------- helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (sel, root = app) => root.querySelector(sel);
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return iso(d); };
  const todayStr = () => iso(new Date());
  const monday = (s) => { const d = parseDay(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
  const fmtDay = (s, o) => parseDay(s).toLocaleDateString("en-CA", o || { weekday: "short", month: "short", day: "numeric" });
  const daysTo = (s) => Math.round((parseDay(s) - parseDay(todayStr())) / 864e5);
  const km1 = (n) => (Math.round(n * 10) / 10).toLocaleString("en-CA");
  const mmss = (sec) => `${Math.floor(sec / 60)}:${pad(Math.round(sec % 60))}`;
  const parsePace = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || "").trim()); return m ? +m[1] * 60 + +m[2] : null; };
  const phaseOf = (s) => PLAN.phases.find((p) => s >= p.a && s <= p.b);
  const firstDay = PLAN.sessions[0].d;
  const lastDay = PLAN.sessions[PLAN.sessions.length - 1].d;

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2800);
  }
  function fail(err, where) { console.error(where, err); toast((err && err.message) || "Something went wrong. Check your connection."); }

  async function callFn(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (_) {}
      throw new Error(msg);
    }
    return data;
  }

  const personName = (id) => (state.profiles.find((p) => p.id === id) || {}).display_name || "Someone";
  const personColor = (id) => `var(--s${(Math.max(0, state.profiles.findIndex((p) => p.id === id)) % 4) + 1})`;

  // ---------- plan per person ----------
  const factorOf = (uid) => Number((state.settings[uid] || {}).volume_factor || 1);
  const roundKm = (n) => Math.max(1, Math.round(n * 2) / 2);
  // Minutes follow the scaled distance. In mixed sessions (strength or bike plus a short run) only the run part changes.
  const MIXED_RUN_MIN_PER_KM = 6.25;
  const scaledMin = (s, km) => (!s.km || km === s.km ? s.min
    : s.sp === "Run" ? Math.round((s.min * km) / s.km)
    : Math.round(s.min + (km - s.km) * MIXED_RUN_MIN_PER_KM));
  // Shortest distance that fits the written "8x3 min" style reps: warm-up + reps + jogs + 1 km cool-down.
  function repsMinKm(s, st, warmKm) {
    const m = s.sp === "Run" && /sub-threshold/i.test(s.ti) && s.x.match(/(\d+)x(\d+) min.*?with (\d+) (min|s) easy jog/);
    if (!m) return 0;
    const n = Number(m[1]), len = Number(m[2]), jogS = Number(m[3]) * (m[4] === "min" ? 60 : 1), z = st.zones || {};
    const zp = len >= 10 ? z.long : len >= 6 ? z.medium : z.short;
    const rep = (Array.isArray(zp) ? zp[0] : zp) || st.threshold_pace_s || 300;
    const km = warmKm + (n * len * 60) / rep + ((n - 1) * jogS) / (st.easy_pace_s || 390) + 1;
    return Math.ceil(km * 2) / 2;
  }
  function sessionsFor(uid) {
    const f = factorOf(uid);
    const st = state.settings[uid] || {};
    const easy = st.easy_pace_s ? `about ${mmss(st.easy_pace_s)}/km` : "at your easy pace";
    return PLAN.sessions.map((s) => {
      let ti = s.ti, x = s.x.replace("about 6:20-6:45/km for now", easy);
      let km = s.km, min = s.min;
      if (f !== 1) {
        const sc = (str) => str.replace(/(\d+(?:\.\d+)?) km/g, (_, n) => `${roundKm(Number(n) * f)} km`);
        ti = sc(ti); x = sc(x);
        x = x.replace(/ \(old best: 246 W, 2018\)/, "").replace(/ Last benchmark: 3:39\/100 m\./, "");
        km = km ? roundKm(km * f) : 0;
        const need = Math.min(s.km || 0, repsMinKm(s, st, roundKm(2 * f)));
        if (need > km) { km = need; x = x.replace(/cool-down to [\d.]+ km total/, `cool-down to ${km} km total`); }
        min = scaledMin(s, km);
      }
      return { ...s, ti, x, km, min };
    });
  }
  const catOfSport = (t) => {
    t = t || "";
    if (/Run/.test(t)) return "Run";
    if (/Ride/.test(t)) return "Bike";
    if (/Swim/.test(t)) return "Swim";
    if (/WeightTraining|Workout|Crossfit/.test(t)) return "Strength";
    if (/Walk|Hike/.test(t)) return "Hike";
    return "Other";
  };

  // Matches planned sessions to Strava activities and Strength Tracker entries for one person.
  function matchUp(sessions, acts, liftDays) {
    const used = new Set(), match = {};
    for (const s of sessions) {
      const a = acts.find((x) => !used.has(x.id) && x.start_local && x.start_local.slice(0, 10) === s.d && catOfSport(x.sport_type) === s.sp);
      if (a) { used.add(a.id); match[s.id] = a; }
      else if (s.sp === "Strength" && liftDays.has(s.d)) match[s.id] = { lifts: true };
    }
    const extraRunKm = acts.filter((a) => !used.has(a.id) && catOfSport(a.sport_type) === "Run").reduce((t, a) => t + (a.distance_m || 0) / 1000, 0);
    return { match, extraRunKm };
  }
  function statusOf(s, log, m) {
    if (log && log.status) return log.status;
    if (m && s.d <= todayStr()) return "auto";
    return "";
  }
  const actualKm = (s, log, m) => (log && log.km != null ? Number(log.km) : m && m.distance_m ? m.distance_m / 1000 : 0);

  // ---------- data ----------
  async function loadShared() {
    const [p, s, l] = await Promise.all([
      sb.from("profiles").select("id, display_name").order("created_at"),
      sb.from("training_settings").select("*"),
      sb.from("strava_links").select("user_id, athlete_name, connected_at, last_sync_at"),
    ]);
    if (p.error) throw p.error;
    state.profiles = p.data || [];
    state.me = state.profiles.find((x) => x.id === state.user.id) || null;
    state.settings = Object.fromEntries((s.data || []).map((r) => [r.user_id, r]));
    state.links = Object.fromEntries((l.data || []).map((r) => [r.user_id, r]));
  }
  async function fetchRange(from, to, uid) {
    const ids = PLAN.sessions.filter((s) => s.d >= from && s.d <= to).map((s) => s.id);
    let lq = sb.from("session_logs").select("*").in("session_id", ids.length ? ids : ["-"]);
    let aq = sb.from("activities").select("*").gte("start_local", from + "T00:00:00").lte("start_local", to + "T23:59:59")
      .eq("hidden_in_app", false).eq("deleted_in_strava", false).order("start_local");
    let eq = sb.from("entries").select("user_id, performed_on").gte("performed_on", from).lte("performed_on", to);
    if (uid) { lq = lq.eq("user_id", uid); aq = aq.eq("user_id", uid); eq = eq.eq("user_id", uid); }
    const [l, a, e] = await Promise.all([lq, aq, eq]);
    if (l.error) throw l.error;
    if (a.error) throw a.error;
    return { logs: l.data || [], acts: a.data || [], entries: e.error ? [] : e.data || [] };
  }
  async function saveLog(sessionId, patch) {
    const row = { user_id: state.user.id, session_id: sessionId, updated_at: new Date().toISOString(), ...patch };
    const { error } = await sb.from("session_logs").upsert(row, { onConflict: "user_id,session_id" });
    if (error) throw error;
  }

  // ---------- routing ----------
  function route() {
    window.scrollTo(0, 0);
    if (state.recovery) return viewNewPassword();
    if (!state.user) { topbar.hidden = tabbar.hidden = true; return viewAuth(); }
    if (!state.me) { topbar.hidden = tabbar.hidden = true; return viewName(); }
    topbar.hidden = tabbar.hidden = false;
    document.getElementById("who").textContent = state.me.display_name;
    const av = document.getElementById("whoav");
    av.textContent = (state.me.display_name || "?").trim().charAt(0).toUpperCase();
    av.style.background = personColor(state.user.id);
    const hash = location.hash.replace(/^#\/?/, "");
    const [path, query] = hash.split("?");
    const params = new URLSearchParams(query || "");
    const part = path.split("/").filter(Boolean)[0] || "";
    const nav = { "": "today", week: "week", overview: "overview", calibration: "overview", activity: "activity", races: "more", kit: "more", me: "more", more: "more" }[part] || "today";
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === nav));
    const views = { "": () => viewToday(params.get("d")), week: viewWeek, overview: viewOverview, calibration: viewCalibration, activity: viewActivity, more: viewMore, races: viewRaces, kit: viewKit, me: () => viewMe(params.get("strava")) };
    Promise.resolve((views[part] || views[""])()).catch((e) => { fail(e, "view"); app.innerHTML = `<div class="card"><p>Couldn't load this page.</p><a class="btn secondary" href="#/">Back to today</a></div>`; });
  }
  window.addEventListener("hashchange", route);
  const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

  // ---------- sign in ----------
  function viewAuth(mode = "in") {
    app.innerHTML = `
      <div class="center" style="margin-top:28px">
        <img src="icons/icon-192.png" alt="" width="72" height="72" style="border-radius:16px">
        <h1>MDS 2027 Training</h1>
        <p class="muted">Same account as Strength Tracker.</p>
      </div>
      <div class="card">
        <div class="seg" style="margin-bottom:8px"><button data-mode="in" class="${mode === "in" ? "on" : ""}">Sign in</button><button data-mode="up" class="${mode === "up" ? "on" : ""}">Create account</button></div>
        <form id="f" autocomplete="on">
          ${mode === "up" ? `<label for="name">First name</label><input id="name" required maxlength="40" autocomplete="given-name">` : ""}
          <label for="email">Email</label><input id="email" type="email" required autocomplete="email" autocapitalize="off">
          <label for="pw">Password ${mode === "up" ? "(at least 6 characters)" : ""}</label>
          <input id="pw" type="password" required minlength="6" autocomplete="${mode === "up" ? "new-password" : "current-password"}">
          <p class="err" id="err"></p>
          <button type="submit" style="width:100%">${mode === "up" ? "Create account" : "Sign in"}</button>
        </form>
        ${mode === "in" ? `<p class="center"><button class="link" id="forgot">Forgot password?</button></p>` : ""}
      </div>`;
    app.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => viewAuth(b.dataset.mode)));
    const err = $("#err");
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault(); err.textContent = "";
      const btn = $("button[type=submit]"); btn.disabled = true;
      const email = $("#email").value.trim(), password = $("#pw").value;
      try {
        if (mode === "up") {
          const { data, error } = await sb.auth.signUp({ email, password, options: { data: { display_name: $("#name").value.trim() } } });
          if (error) throw error;
          if (!data.session) { err.textContent = "Check your email to confirm, then sign in."; btn.disabled = false; return; }
        } else {
          const { error } = await sb.auth.signInWithPassword({ email, password });
          if (error) throw error;
        }
      } catch (e) { err.textContent = /invalid login/i.test(e.message) ? "Email or password is wrong." : e.message; btn.disabled = false; }
    };
    const forgot = $("#forgot");
    if (forgot) forgot.onclick = async () => {
      const email = $("#email").value.trim();
      if (!email) { err.textContent = "Type your email first."; return; }
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      err.textContent = error ? error.message : "If that email has an account, a reset link is on its way.";
    };
  }
  function viewNewPassword() {
    topbar.hidden = tabbar.hidden = true;
    app.innerHTML = `<div class="card"><h1>New password</h1><form id="f"><label for="pw">New password</label>
      <input id="pw" type="password" minlength="6" required autocomplete="new-password"><p class="err" id="err"></p><button>Save</button></form></div>`;
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault();
      const { error } = await sb.auth.updateUser({ password: $("#pw").value });
      if (error) { $("#err").textContent = error.message; return; }
      state.recovery = false; toast("Password updated"); go("#/");
    };
  }
  function viewName() {
    const suggested = (state.user.user_metadata || {}).display_name || "";
    app.innerHTML = `<div class="card" style="margin-top:28px"><h1>Welcome!</h1><form id="f"><label for="name">First name</label>
      <input id="name" required maxlength="40" value="${esc(suggested)}"><p class="err" id="err"></p><button>Continue</button></form></div>`;
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault();
      const { error } = await sb.from("profiles").upsert({ id: state.user.id, display_name: $("#name").value.trim() });
      if (error) { $("#err").textContent = error.message; return; }
      await loadShared(); route();
    };
  }

  // ---------- today ----------
  const DUNES = `<svg class="dunes" viewBox="0 0 600 70" preserveAspectRatio="none" aria-hidden="true">
    <rect width="600" height="70" fill="var(--accent)" opacity=".12"/><circle cx="480" cy="26" r="14" fill="var(--accent)" opacity=".8"/>
    <path d="M0 50 C100 28 170 30 250 46 S430 26 600 44 V70 H0Z" fill="var(--accent)" opacity=".3"/>
    <path d="M0 60 C120 46 220 50 300 58 S480 48 600 56 V70 H0Z" fill="var(--accent)" opacity=".55"/></svg>`;

  // Personal targets from the latest calibration: 80/20 for easy and long runs, Norwegian sub-threshold for quality.
  function zoneLine(s) {
    const z = (state.settings[state.user.id] || {}).zones;
    if (!z || !z.easy) return `<p class="sub">Your personal paces and HR targets appear here after your first calibration (More → Calibration).</p>`;
    const quality = /track|tempo|threshold|interval|\dx\d|sub-?t/i.test(s.ti + " " + s.x);
    if (/sub-threshold|singles/i.test(s.ti + " " + s.x)) {
      const len = /10 min/.test(s.ti) ? z.long : /6 min/.test(s.ti) ? z.medium : z.short;
      return `<div class="note"><b>Your targets</b> · Sub-threshold reps: HR ${z.subT ? `${z.subT[0]}–${z.subT[1]}` : "–"}${z.lthr ? ` (stay under LTHR ${z.lthr})` : ""}, about ${Array.isArray(len) ? `${p2(len[0])}–${p2(len[1])}` : p2(len)}/km. If heart rate climbs over the range, slow down: heart rate wins over pace. Recoveries and warm-up in 80/20 zone 1–2${z.z2hr ? ` (HR under ${z.z2hr})` : ""}.</div>`;
    }
    if (quality) return `<div class="note"><b>Your targets</b> · As written: ${/10K/i.test(s.x) && z.tenK ? `reps at 10K pace ≈ ${mmss(z.tenK)}/km (near your threshold, so keep reps short and smooth)` : `hard parts in 80/20 zone 3–4`}.<br>Norwegian sub-threshold alternative: HR ${z.subT ? `${z.subT[0]}–${z.subT[1]}` : "–"}; reps of ~3 min at ${p2(z.short)}/km, ~6 min at ${p2(z.medium)}/km. Recoveries and warm-up in 80/20 zone 1–2${z.z2hr ? ` (HR under ${z.z2hr})` : ""}.</div>`;
    const long = /long/i.test(s.ti);
    return `<div class="note"><b>Your targets</b> · 80/20 zone 2: ${mmss(z.easy[1])}–${mmss(z.easy[0])}/km${z.z2hr ? `, HR under ${z.z2hr}` : ""}${long && z.hrMax ? `. Norwegian long-run range ${Math.round(z.hrMax * 0.70)}–${Math.round(z.hrMax * 0.75)} bpm` : ""}. If heart rate and pace disagree, follow heart rate.</div>`;
  }

  async function viewToday(d) {
    if (d) day = d;
    if (!day) day = todayStr() < firstDay ? firstDay : todayStr();
    const mine = sessionsFor(state.user.id).filter((s) => s.d === day);
    app.innerHTML = `<p class="muted center pad">Loading…</p>`;
    const { logs, acts, entries } = await fetchRange(day, day, state.user.id);
    const logMap = Object.fromEntries(logs.map((l) => [l.session_id, l]));
    const { match } = matchUp(mine, acts, new Set(entries.map((e) => e.performed_on)));
    const ph = phaseOf(day);
    const nextS = sessionsFor(state.user.id).find((s) => s.d > day);
    const connected = !!state.links[state.user.id];

    const card = (s, first) => {
      const log = logMap[s.id] || {}, m = match[s.id], st = statusOf(s, log, m);
      const stLabel = { done: "Done", swapped: "Did something else", skipped: "Skipped", auto: m && m.lifts ? "Logged in Strength" : "Synced from Strava" }[st] || "";
      const strava = m && !m.lifts ? `<div class="note">From Strava: <b>${esc(m.name || m.sport_type)}</b> · ${m.distance_m ? km1(m.distance_m / 1000) + " km · " : ""}${m.moving_s ? Math.round(m.moving_s / 60) + " min" : ""}${m.avg_hr ? " · " + Math.round(m.avg_hr) + " bpm" : ""}
        ${log.km == null ? `<br><button class="secondary" data-use="${s.id}" style="margin-top:8px">Use these numbers</button>` : ""}</div>` : "";
      const lift = s.sp === "Strength" ? `<p><a class="btn secondary" href="${esc(cfg.STRENGTH_URL || "#")}">Open Strength Tracker</a> ${m && m.lifts ? `<span class="sub">Lifts logged today ✓</span>` : ""}</p>` : "";
      const zl = s.sp === "Run" ? zoneLine(s) : "";
      return `<div class="card ${s.tag === "KEY" ? "key" : ""} ${first ? "hero" : ""}">${first ? DUNES : ""}
        <div class="sub">${esc(fmtDay(s.d, { weekday: "long", month: "long", day: "numeric" }))} · ${esc(s.t)} · Week ${s.w}</div>
        <h2 class="${first ? "title-xl" : ""}" style="margin:4px 0">${esc(s.ti)}</h2>
        <div class="chips"><span class="chip ${s.tag === "KEY" ? "key" : ""}">${s.tag}</span><span class="chip">${esc(s.sp)}</span>${s.km ? `<span class="chip">${km1(s.km)} km</span>` : ""}<span class="chip">${s.min} min</span>${stLabel ? `<span class="chip ok">${esc(stLabel)}</span>` : ""}</div>
        <p>${esc(s.x)}</p>${zl}${strava}${lift}
        <form data-log="${s.id}">
          <div class="grid3">
            <div><label for="km-${s.id}">Actual km</label><input id="km-${s.id}" name="km" inputmode="decimal" value="${esc(log.km ?? "")}"></div>
            <div><label for="mn-${s.id}">Minutes</label><input id="mn-${s.id}" name="minutes" inputmode="numeric" value="${esc(log.minutes ?? "")}"></div>
            <div><label for="rp-${s.id}">RPE 1–10</label><input id="rp-${s.id}" name="rpe" inputmode="numeric" value="${esc(log.rpe ?? "")}"></div>
          </div>
          <label for="nt-${s.id}">Notes</label><input id="nt-${s.id}" name="note" maxlength="300" value="${esc(log.note ?? "")}" placeholder="Legs, sleep, niggles…">
          <div class="row" style="margin-top:10px">
            <button class="sea" name="st" value="done">✓ Done</button><button class="secondary" name="st" value="swapped">Did something else</button>
            <button class="secondary" name="st" value="skipped">Skipped</button>${log.status ? `<button class="secondary" name="st" value="">Clear</button>` : ""}
          </div>
        </form></div>`;
    };

    const counts = PLAN.races.filter((r) => daysTo(r.d) >= 0).map((r) => `<div class="${r.a ? "a" : ""}"><b>${daysTo(r.d)}</b><span class="small">days to ${esc(r.n)}${r.est ? " (est.)" : ""}</span></div>`).join("");
    app.innerHTML = `
      <div class="pagehead"><div><div class="eyebrow">${esc(fmtDay(day, { weekday: "short", month: "short", day: "numeric" }))}${ph ? " · " + esc(ph.n.replace(/ ·.*/, "")) : ""}</div><h1>${day === todayStr() ? "Today" : esc(fmtDay(day, { weekday: "long" }))}</h1></div>
      <div class="seg"><button id="prev" aria-label="Previous day">‹</button><button id="now" class="${day === todayStr() ? "on" : ""}">Today</button><button id="next" aria-label="Next day">›</button></div></div>
      ${!connected ? `<div class="note">Connect Strava so your activities fill in automatically. <a href="#/me">Connect now</a></div>` : ""}
      ${mine.length ? mine.map((s, i) => card(s, i === 0)).join("") :
        `<div class="card hero">${DUNES}<h2 class="title-xl" style="margin:0">${day > lastDay ? "Next phase coming" : "Rest day"}</h2>
         <p>${day > lastDay ? "Phase 1 ends Jan 31, 2027. Phase 2 sessions are added at the end-of-phase review." : nextS ? `Next up: ${esc(nextS.ti)} on ${esc(fmtDay(nextS.d))}.` : ""}</p></div>`}
      <h2>Countdown</h2><div class="countdown">${counts}</div>`;

    $("#prev").onclick = () => { day = addDays(day, -1); viewToday(); };
    $("#next").onclick = () => { day = addDays(day, 1); viewToday(); };
    $("#now").onclick = () => { day = todayStr() < firstDay ? firstDay : todayStr(); viewToday(); };
    app.querySelectorAll("[data-use]").forEach((b) => (b.onclick = async () => {
      const m = match[b.dataset.use];
      try {
        await saveLog(b.dataset.use, { km: m.distance_m ? Math.round(m.distance_m / 100) / 10 : null, minutes: m.moving_s ? Math.round(m.moving_s / 60) : null, strava_activity_id: m.strava_id, status: (logMap[b.dataset.use] || {}).status || "done" });
        toast("Saved from Strava"); viewToday();
      } catch (e) { fail(e, "use"); }
    }));
    app.querySelectorAll("form[data-log]").forEach((f) => (f.onsubmit = async (ev) => {
      ev.preventDefault();
      const id = f.dataset.log, sub = ev.submitter, num = (v) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
      const rpe = num(f.rpe.value);
      const patch = { km: num(f.km.value), minutes: num(f.minutes.value), rpe: rpe ? Math.min(10, Math.max(1, Math.round(rpe))) : null, note: f.note.value.trim() || null };
      if (sub && sub.name === "st") patch.status = sub.value || null;
      const m = match[id]; if (m && m.strava_id) patch.strava_activity_id = m.strava_id;
      try { await saveLog(id, patch); toast(patch.status ? "Saved: " + (patch.status === "swapped" ? "did something else" : patch.status) : "Saved"); viewToday(); } catch (e) { fail(e, "log"); }
    }));
  }

  // ---------- week ----------
  function weekSummary(uid, logs, acts, entries, from, to) {
    const ss = sessionsFor(uid).filter((s) => s.d >= from && s.d <= to);
    const myLogs = Object.fromEntries(logs.filter((l) => l.user_id === uid).map((l) => [l.session_id, l]));
    const myActs = acts.filter((a) => a.user_id === uid);
    const { match, extraRunKm } = matchUp(ss, myActs, new Set(entries.filter((e) => e.user_id === uid).map((e) => e.performed_on)));
    let planKm = 0, actKm = extraRunKm, keyN = 0, keyD = 0, doneN = 0;
    for (const s of ss) {
      const st = statusOf(s, myLogs[s.id], match[s.id]);
      if (s.km) planKm += s.km;
      if (s.sp === "Run") actKm += actualKm(s, myLogs[s.id], match[s.id]);
      else if (myLogs[s.id] && myLogs[s.id].km != null && !(match[s.id] && match[s.id].distance_m)) actKm += Number(myLogs[s.id].km);
      if (s.tag === "KEY") { keyN++; if (["done", "swapped", "auto"].includes(st)) keyD++; }
      if (["done", "swapped", "auto"].includes(st)) doneN++;
    }
    return { ss, myLogs, match, planKm, actKm, keyN, keyD, doneN, lastAct: myActs[myActs.length - 1] };
  }
  async function viewWeek() {
    if (!weekStart) weekStart = monday(todayStr() < firstDay ? firstDay : todayStr());
    const to = addDays(weekStart, 6);
    app.innerHTML = `<p class="muted center pad">Loading…</p>`;
    const { logs, acts, entries } = await fetchRange(weekStart, to, weekMode === "me" ? state.user.id : null);
    const wN = Math.floor((parseDay(weekStart) - parseDay(monday(firstDay))) / 6048e5) + 1;
    const head = `<div class="pagehead"><div><div class="eyebrow">${wN >= 1 ? "Week " + wN : "Pre-season"} · ${esc(fmtDay(weekStart, { month: "short", day: "numeric" }))} – ${esc(fmtDay(to, { month: "short", day: "numeric" }))}</div><h1>${weekStart === monday(todayStr()) ? "This week" : "Week"}</h1></div>
      <div class="seg"><button id="wp" aria-label="Previous week">‹</button><button id="wn" class="${weekStart === monday(todayStr()) ? "on" : ""}">Now</button><button id="wx" aria-label="Next week">›</button></div></div>
      <div class="seg full" style="margin:0 0 12px"><button data-mode="me" class="${weekMode === "me" ? "on" : ""}">Me</button><button data-mode="group" class="${weekMode === "group" ? "on" : ""}">Everyone</button></div>`;
    let body = "";
    if (weekMode === "me") {
      const w = weekSummary(state.user.id, logs, acts, entries, weekStart, to);
      const pct = w.planKm ? Math.min(100, (w.actKm / w.planKm) * 100) : 0;
      body = w.ss.length ? `
        <div class="stats">
          <div class="stat"><span class="sub">Run km · actual / plan</span><b>${km1(w.actKm)} / ${km1(w.planKm)}</b><div class="bar"><i class="${w.actKm > w.planKm * 1.15 ? "over" : ""}" style="width:${pct}%"></i></div></div>
          <div class="stat"><span class="sub">KEY sessions</span><b>${w.keyD} / ${w.keyN}</b><div class="bar"><i style="width:${w.keyN ? (w.keyD / w.keyN) * 100 : 0}%"></i></div></div>
          <div class="stat"><span class="sub">All sessions</span><b>${w.doneN} / ${w.ss.length}</b><div class="bar"><i style="width:${(w.doneN / w.ss.length) * 100}%"></i></div></div>
        </div>
        ${w.actKm > w.planKm * 1.15 ? `<p class="note">More than 15% over planned running. Watch calves and Achilles; keep next week as written.</p>` : ""}
        ${to < todayStr() && w.keyN - w.keyD >= 2 ? `<p class="note">2+ KEY sessions missed. Don't make them up; carry on with next week.</p>` : ""}
        <div class="card" style="padding:2px 14px"><ul class="list">${w.ss.map((s) => {
          const st = statusOf(s, w.myLogs[s.id], w.match[s.id]), mark = { done: "✓", auto: "✓", swapped: "↔", skipped: "✕" }[st] || "";
          const lg = w.myLogs[s.id] || {}, m = w.match[s.id];
          const km = lg.km != null ? `did ${km1(lg.km)} km` : m && m.distance_m ? `Strava ${km1(m.distance_m / 1000)} km` : "";
          return `<li class="${s.d === todayStr() ? "today-row" : ""}"><a href="#/?d=${s.d}"><span><div>${esc(fmtDay(s.d))} · ${esc(s.ti)}</div><div class="sub">${s.tag}${km ? " · " + km : ""}${lg.rpe ? " · RPE " + lg.rpe : ""}</div></span><span class="tick ${st}">${mark}</span></a></li>`;
        }).join("")}</ul></div>`
        : `<div class="card"><p>No sessions loaded for this week yet. ${esc((phaseOf(weekStart) || { n: "" }).n)} is added at the next phase review.</p></div>`;
    } else {
      const people = state.profiles.filter((p) => state.settings[p.id] || state.links[p.id] || logs.some((l) => l.user_id === p.id) || p.id === state.user.id);
      body = people.map((p) => {
        const w = weekSummary(p.id, logs, acts, entries, weekStart, to);
        const pct = w.planKm ? Math.min(100, (w.actKm / w.planKm) * 100) : 0;
        return `<div class="card"><div class="spread"><h3><span class="swatch" style="background:${personColor(p.id)}"></span>${esc(p.display_name)}</h3>
          <span class="sub">${state.links[p.id] ? "Strava ✓" : "Strava not connected"} · plan ×${factorOf(p.id).toFixed(2)}</span></div>
          <div class="stats" style="margin-top:8px">
            <div class="stat"><span class="sub">Run km</span><b>${km1(w.actKm)} / ${km1(w.planKm)}</b><div class="bar"><i style="width:${pct}%"></i></div></div>
            <div class="stat"><span class="sub">KEY done</span><b>${w.keyD} / ${w.keyN}</b></div>
            <div class="stat"><span class="sub">Sessions</span><b>${w.doneN} / ${w.ss.length}</b></div>
          </div>
          ${w.lastAct ? `<p class="sub">Latest: ${esc(w.lastAct.name || w.lastAct.sport_type)} · ${esc(fmtDay(w.lastAct.start_local.slice(0, 10)))}${w.lastAct.distance_m ? " · " + km1(w.lastAct.distance_m / 1000) + " km" : ""}</p>` : ""}</div>`;
      }).join("");
    }
    app.innerHTML = head + body;
    app.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => { weekMode = b.dataset.mode; viewWeek(); }));
    $("#wp").onclick = () => { weekStart = addDays(weekStart, -7); viewWeek(); };
    $("#wx").onclick = () => { weekStart = addDays(weekStart, 7); viewWeek(); };
    $("#wn").onclick = () => { weekStart = monday(todayStr() < firstDay ? firstDay : todayStr()); viewWeek(); };
  }

  // ---------- activity (Strava) ----------
  const SPORTS = ["Run", "TrailRun", "Walk", "Hike", "Ride", "VirtualRide", "Swim", "WeightTraining", "Workout", "Yoga", "Rowing", "Elliptical", "StairStepper", "NordicSki", "Snowshoe"];
  async function viewActivity() {
    const link = state.links[state.user.id];
    if (!link) {
      app.innerHTML = `<h1>Activity</h1><div class="card"><p>Connect Strava to see your activities here, add new ones and edit them.</p><a class="btn" href="#/me">Connect Strava</a></div>`;
      return;
    }
    app.innerHTML = `<p class="muted center pad">Loading…</p>`;
    const from = addDays(todayStr(), -60);
    const { data, error } = await sb.from("activities").select("*").eq("user_id", state.user.id).eq("hidden_in_app", false).eq("deleted_in_strava", false)
      .gte("start_local", from + "T00:00:00").order("start_local", { ascending: false }).limit(200);
    if (error) throw error;
    const nowLocal = (() => { const d = new Date(); return `${iso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; })();
    app.innerHTML = `
      <div class="spread"><h1>Activity</h1><button class="secondary" id="sync">↻ Sync from Strava</button></div>
      <p class="sub">Strava ${esc(link.athlete_name || "")} · last sync ${link.last_sync_at ? esc(new Date(link.last_sync_at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" })) : "never"}. New activities arrive automatically.</p>
      <details class="card"><summary><b>Add an activity</b> <span class="sub">(creates it in Strava)</span></summary>
        <form id="add">
          <label for="an">Name</label><input id="an" name="name" required maxlength="120" placeholder="Pack hike, 6 kg">
          <div class="grid2"><div><label for="as">Sport</label><select id="as" name="sport_type">${SPORTS.map((s) => `<option>${s}</option>`).join("")}</select></div>
          <div><label for="at">Start</label><input id="at" name="start" type="datetime-local" required value="${nowLocal}"></div></div>
          <div class="grid2"><div><label for="ad">Duration (min)</label><input id="ad" name="minutes" inputmode="numeric" required></div>
          <div><label for="ak">Distance (km)</label><input id="ak" name="km" inputmode="decimal"></div></div>
          <label for="ade">Description</label><textarea id="ade" name="description" maxlength="1000"></textarea>
          <label class="row" style="color:var(--text)"><input type="checkbox" name="trainer" style="width:auto"> Indoor / trainer</label>
          <p class="err" id="adderr"></p><button>Add to Strava</button>
        </form></details>
      <div class="card" style="padding:2px 14px"><ul class="list" id="acts">${data.length ? data.map((a) => `
        <li><a href="#" data-edit="${a.strava_id}"><span><div>${esc(a.name || a.sport_type)}</div>
        <div class="sub">${esc(fmtDay(a.start_local.slice(0, 10)))} · ${esc(a.sport_type || "")}${a.distance_m ? " · " + km1(a.distance_m / 1000) + " km" : ""}${a.moving_s ? " · " + Math.round(a.moving_s / 60) + " min" : ""}${a.source === "app" ? " · added here" : ""}</div></span><span class="sub">Edit ›</span></a></li>`).join("")
        : `<li><div class="item"><span class="sub">No activities in the last 60 days. Tap Sync.</span></div></li>`}</ul></div>
      <div id="editor"></div>`;

    $("#sync").onclick = async (ev) => {
      ev.target.disabled = true;
      try { const r = await callFn("strava-api", { action: "sync", days: 30 }); toast(`Synced ${r.count} activities`); await loadShared(); viewActivity(); }
      catch (e) { fail(e, "sync"); ev.target.disabled = false; }
    };
    $("#add").onsubmit = async (ev) => {
      ev.preventDefault();
      const f = ev.target, btn = f.querySelector("button"); btn.disabled = true; $("#adderr").textContent = "";
      try {
        await callFn("strava-api", { action: "create", name: f.elements["name"].value.trim(), sport_type: f.sport_type.value, start_local: f.start.value,
          elapsed_s: Math.round(Number(f.minutes.value) * 60), distance_m: f.km.value ? Number(f.km.value.replace(",", ".")) * 1000 : 0,
          description: f.description.value.trim(), trainer: f.trainer.checked });
        toast("Added to Strava"); viewActivity();
      } catch (e) { $("#adderr").textContent = e.message; btn.disabled = false; }
    };
    app.querySelectorAll("[data-edit]").forEach((el) => (el.onclick = (ev) => {
      ev.preventDefault();
      const a = data.find((x) => String(x.strava_id) === el.dataset.edit);
      const ed = $("#editor");
      ed.innerHTML = `<div class="card key"><h2 style="margin-top:0">Edit activity</h2><form id="ed">
        <label for="en">Name</label><input id="en" name="name" maxlength="120" value="${esc(a.name || "")}">
        <label for="es">Sport</label><select id="es" name="sport_type">${[...new Set([a.sport_type, ...SPORTS])].filter(Boolean).map((s) => `<option ${s === a.sport_type ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        <label for="ede">Description</label><textarea id="ede" name="description" maxlength="1000">${esc(a.description || "")}</textarea>
        <label class="row" style="color:var(--text)"><input type="checkbox" name="trainer" style="width:auto" ${a.trainer ? "checked" : ""}> Indoor / trainer</label>
        <p class="err" id="ederr"></p>
        <div class="row"><button>Save to Strava</button><button type="button" class="secondary" id="hide">Remove from app</button></div>
        <p class="sub">Strava doesn't let other apps delete activities. To delete it everywhere, open it in Strava: <a href="https://www.strava.com/activities/${encodeURIComponent(a.strava_id)}">strava.com/activities/${esc(a.strava_id)}</a>. The app removes it automatically once it's deleted there.</p>
      </form></div>`;
      ed.scrollIntoView({ behavior: "smooth" });
      $("#ed").onsubmit = async (e2) => {
        e2.preventDefault();
        const f = e2.target;
        try {
          await callFn("strava-api", { action: "update", strava_id: a.strava_id, name: f.elements["name"].value.trim(), sport_type: f.sport_type.value, description: f.description.value, trainer: f.trainer.checked });
          toast("Updated in Strava"); viewActivity();
        } catch (e) { $("#ederr").textContent = e.message; }
      };
      $("#hide").onclick = async () => {
        const { error: e3 } = await sb.from("activities").update({ hidden_in_app: true }).eq("id", a.id);
        if (e3) return fail(e3, "hide");
        toast("Removed from the app (still in Strava)"); viewActivity();
      };
    }));
  }

  // ---------- races & tests ----------
  async function viewRaces() {
    const { data, error } = await sb.from("test_results").select("*");
    if (error) throw error;
    const mine = Object.fromEntries(data.filter((r) => r.user_id === state.user.id).map((r) => [r.test_id, r]));
    const derived = (id, v) => {
      if (id === "bike20" && Number(v) > 0) return `Estimated FTP ${Math.round(Number(v) * 0.95)} W (95% of 20-min power)`;
      if (id === "swim400") { const s = parsePace(v); return s ? `Pace ${mmss(s / 4)}/100 m` : ""; }
      return "";
    };
    app.innerHTML = `<div class="pagehead"><div><a class="eyebrow" href="#/more" style="text-decoration:none">‹ More</a><h1>Races and tests</h1></div></div>
      ${PLAN.races.map((r) => { const n = daysTo(r.d); return `<div class="card ${r.a ? "key" : ""}"><div class="spread"><h3>${esc(r.n)}</h3><b style="font-size:26px">${n >= 0 ? n + " d" : "✓"}</b></div><p class="sub">${esc(fmtDay(r.d, { weekday: "short", month: "short", day: "numeric", year: "numeric" }))} · ${esc(r.s)}</p></div>`; }).join("")}
      <h2>Tests</h2>
      ${PLAN.tests.map((t) => {
        const m = mine[t.id] || {};
        const others = data.filter((r) => r.user_id !== state.user.id && r.test_id === t.id && r.result);
        return `<div class="card"><h3>${esc(t.n)}</h3><p class="sub">Planned ${esc(fmtDay(t.d, { month: "short", day: "numeric", year: "numeric" }))} · ${esc(t.prev)}</p>
          <form data-test="${t.id}" class="grid2"><div><label for="r-${t.id}">Result (${esc(t.u)})</label><input id="r-${t.id}" name="result" maxlength="40" value="${esc(m.result || "")}"></div>
          <div><label for="d-${t.id}">Date</label><input id="d-${t.id}" name="done_on" type="date" value="${esc(m.done_on || "")}"></div></form>
          <p class="sub" style="color:var(--sea);font-weight:600" id="dv-${t.id}">${esc(derived(t.id, m.result))}</p>
          ${others.map((o) => `<p class="sub"><span class="swatch" style="background:${personColor(o.user_id)}"></span>${esc(personName(o.user_id))}: ${esc(o.result)}${derived(t.id, o.result) ? " · " + esc(derived(t.id, o.result)) : ""}</p>`).join("")}</div>`;
      }).join("")}`;
    app.querySelectorAll("form[data-test]").forEach((f) => (f.onchange = async () => {
      const id = f.dataset.test;
      const row = { user_id: state.user.id, test_id: id, result: f.result.value.trim() || null, done_on: f.done_on.value || null, updated_at: new Date().toISOString() };
      const { error: e } = await sb.from("test_results").upsert(row, { onConflict: "user_id,test_id" });
      if (e) return fail(e, "test");
      $("#dv-" + id).textContent = derived(id, row.result); toast("Saved");
    }));
  }

  // ---------- more ----------
  const ICON = {
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    pack: '<path d="M7 7a5 5 0 0 1 10 0v13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1z"/><path d="M7 12h10M10 16h4"/>',
    gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 18 4-6"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    lift: '<path d="M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"/>',
    warn: '<path d="M12 8v5M12 17h.01"/><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    dot: '<circle cx="12" cy="12" r="5" fill="currentColor"/>',
    check: '<path d="m5 12 5 5L20 7"/>',
    chev: '<path d="m9 6 6 6-6 6"/>',
  };
  const svg = (k, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
  function viewMore() {
    const row = (href, ic, t, d) => `<li><a href="${href}"><span class="ic">${svg(ic, 20)}</span><span style="flex:1"><b style="display:block;font-weight:600">${t}</b><span class="sub">${d}</span></span><span class="chev">${svg("chev", 16)}</span></a></li>`;
    app.innerHTML = `<div class="pagehead"><div><div class="eyebrow">MDS 2027</div><h1>More</h1></div></div>
      <div class="card more" style="padding:2px 16px"><ul class="list">
        ${row("#/races", "flag", "Races and tests", "Countdowns, results, estimated FTP and swim pace")}
        ${row("#/kit", "pack", "Pack and kit", "MDS kit checklist")}
        ${row("#/calibration", "gauge", "Calibration", "80/20 zones, Norwegian targets, readiness, together gap")}
        ${row("#/me", "user", "Me and Strava", "Strava connection, volume factor, paces, heart rate")}
        ${row(esc(cfg.STRENGTH_URL || "#"), "lift", "Strength Tracker", "Log lifts; they count toward strength sessions")}
      </ul></div>`;
  }

  // ---------- kit ----------
  async function viewKit() {
    const { data, error } = await sb.from("kit_items").select("*").eq("user_id", state.user.id);
    if (error) throw error;
    const byKey = Object.fromEntries(data.map((r) => [r.item_key, r]));
    const groups = {};
    for (const [g, arr] of Object.entries(PLAN.kit)) groups[g] = arr.map((n) => ({ key: g + "|" + n, n })).filter((i) => !(byKey[i.key] || {}).removed);
    for (const r of data) if (r.item_key.startsWith("custom:") && !r.removed) (groups[r.grp] = groups[r.grp] || []).push({ key: r.item_key, n: r.label });
    let tot = 0, ok = 0;
    const html = Object.entries(groups).map(([g, items]) => `<div class="card"><h3>${esc(g)}</h3>${items.map((i) => {
      tot++; const c = !!(byKey[i.key] || {}).checked; if (c) ok++;
      return `<label class="kit ${c ? "ok" : ""}"><input type="checkbox" data-k="${esc(i.key)}" ${c ? "checked" : ""}><span>${esc(i.n)}</span><button type="button" data-rm="${esc(i.key)}" aria-label="Remove ${esc(i.n)}">✕</button></label>`;
    }).join("")}<form class="row" data-g="${esc(g)}" style="margin-top:8px"><input placeholder="Add item" maxlength="120" aria-label="Add item to ${esc(g)}" style="flex:1"><button>Add</button></form></div>`).join("");
    app.innerHTML = `<div class="pagehead"><div><a class="eyebrow" href="#/more" style="text-decoration:none">‹ More</a><h1>Pack and kit</h1></div><b class="num">${ok} / ${tot} ready</b></div>
      <p class="note">Starter list for a self-sufficient MDS 120. It is not the official mandatory list: check every item against the 2027 MDS rulebook when it's published.</p>${html}`;
    const up = async (row) => { const { error: e } = await sb.from("kit_items").upsert({ user_id: state.user.id, updated_at: new Date().toISOString(), ...row }, { onConflict: "user_id,item_key" }); if (e) throw e; };
    app.querySelectorAll("[data-k]").forEach((cb) => (cb.onchange = () => up({ item_key: cb.dataset.k, checked: cb.checked }).then(viewKit).catch((e) => fail(e, "kit"))));
    app.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = (ev) => { ev.preventDefault(); up({ item_key: b.dataset.rm, removed: true }).then(viewKit).catch((e) => fail(e, "kit")); }));
    app.querySelectorAll("form[data-g]").forEach((f) => (f.onsubmit = (ev) => {
      ev.preventDefault(); const v = f.querySelector("input").value.trim(); if (!v) return;
      up({ item_key: "custom:" + crypto.randomUUID(), label: v, grp: f.dataset.g }).then(viewKit).catch((e) => fail(e, "kit"));
    }));
  }

  // ---------- me: Strava, plan settings ----------
  const themePref = () => { try { return localStorage.getItem("theme") || "light"; } catch (_) { return "light"; } };
  async function calibrate() {
    const from = addDays(todayStr(), -56);
    const { data, error } = await sb.from("activities").select("sport_type, start_local, distance_m, moving_s")
      .eq("user_id", state.user.id).eq("deleted_in_strava", false).gte("start_local", from + "T00:00:00");
    if (error) throw error;
    const runs = (data || []).filter((a) => catOfSport(a.sport_type) === "Run" && a.distance_m > 1000 && a.moving_s > 0);
    if (runs.length < 3) return null;
    const weeklyKm = runs.reduce((t, a) => t + a.distance_m / 1000, 0) / 8;
    const paces = runs.filter((a) => a.distance_m >= 4000).map((a) => a.moving_s / (a.distance_m / 1000)).sort((a, b) => a - b);
    const median = paces.length ? paces[Math.floor(paces.length / 2)] : null;
    const fastest = runs.filter((a) => a.distance_m >= 5000 && a.distance_m <= 21500).map((a) => a.moving_s / (a.distance_m / 1000)).sort((a, b) => a - b)[0] || null;
    const factor = Math.min(1.2, Math.max(0.4, Math.round(((weeklyKm + 5) / 25) * 20) / 20));
    return { runs: runs.length, weeklyKm, easy: median ? Math.round(median + 15) : null, threshold: fastest ? Math.round(fastest) : null, factor };
  }
  async function viewMe(stravaStatus) {
    if (stravaStatus) {
      const msg = { ok: "Strava connected. Your last 120 days are in.", readonly: "Connected, but without permission to add or edit. Reconnect and allow all boxes.", denied: "Strava connection cancelled.", expired: "That took too long. Try connecting again.", error: "Strava connection failed. Try again." }[stravaStatus];
      if (msg) toast(msg);
      await loadShared();
      history.replaceState(null, "", "#/me");
    }
    const link = state.links[state.user.id];
    const st = state.settings[state.user.id] || {};
    app.innerHTML = `<div class="pagehead"><div><a class="eyebrow" href="#/more" style="text-decoration:none">‹ More</a><h1>${esc(state.me.display_name)}</h1></div></div>
      <div class="card ${link ? "" : "key"}"><h2 style="margin-top:0">Strava</h2>
        ${link ? `<p>Connected as <b>${esc(link.athlete_name || "your Strava account")}</b>. Last sync: ${link.last_sync_at ? esc(new Date(link.last_sync_at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" })) : "never"}</p>
          <div class="row"><a class="btn secondary" href="#/activity">See activities</a><button class="secondary" id="disc">Disconnect</button></div>
          <details style="margin-top:10px"><summary class="sub">Automatic sync setup (one time, for the whole app)</summary>
            <p class="sub">Registers this app with Strava so new, edited and deleted activities arrive by themselves. Only needed once; if it's already on, Strava says so.</p>
            <button class="secondary" id="sub">Turn on automatic sync</button></details>`
        : `<p>Connect Strava so your runs, rides and swims fill in the plan automatically, and so you can add or edit activities from here. Strava will ask you to approve access.</p><button id="conn">Connect Strava</button>`}
        <p class="err" id="serr"></p></div>
      <div class="card"><h2 style="margin-top:0">My plan</h2>
        <p class="sub">Everyone follows the same races and weekly structure. Your distances are the plan × your volume factor, and the long-run pace uses your easy pace.</p>
        <div id="cal"></div>
        <form id="set">
          <div class="grid2">
            <div><label for="vf">Volume factor (1.00 = Manuel's plan)</label><input id="vf" name="vf" inputmode="decimal" value="${esc(st.volume_factor ?? "1.00")}"></div>
            <div><label for="md">MDS distance target</label><select id="md" name="md"><option value="">Not decided</option>${[70, 100, 120].map((n) => `<option ${st.mds_distance === n ? "selected" : ""}>${n}</option>`).join("")}</select></div>
            <div><label for="ep">Easy pace (min:sec per km)</label><input id="ep" name="ep" placeholder="6:30" value="${st.easy_pace_s ? mmss(st.easy_pace_s) : ""}"></div>
            <div><label for="tp">Threshold pace (min:sec per km)</label><input id="tp" name="tp" placeholder="5:10" value="${st.threshold_pace_s ? mmss(st.threshold_pace_s) : ""}"></div>
            <div><label for="mh">Max heart rate (if known)</label><input id="mh" name="mh" inputmode="numeric" placeholder="from a test or race" value="${esc(st.max_hr ?? "")}"></div>
            <div><label for="lt">Threshold HR / LTHR (if known)</label><input id="lt" name="lt" inputmode="numeric" placeholder="20-min test, last 15 min" value="${esc(st.lthr ?? "")}"></div>
            <div><label for="rh">Resting heart rate</label><input id="rh" name="rh" inputmode="numeric" placeholder="Apple Watch / Hume" value="${esc(st.resting_hr ?? "")}"></div>
          </div>
          <p class="sub">Paces update automatically at each monthly calibration (<a href="#/calibration">see Calibration</a>). Heart-rate values you enter here override the estimates.</p>
          <p class="err" id="seterr"></p><div class="row"><button>Save plan settings</button>${link ? `<button type="button" class="secondary" id="calb">Suggest from my Strava</button>` : ""}</div>
        </form></div>
      <div class="card"><h2 style="margin-top:0">Appearance</h2><p class="sub">Saved on this phone only.</p>
        <div class="seg full" role="group" aria-label="Appearance">${[["light", "Light"], ["dark", "Dark"], ["auto", "Match phone"]].map(([v, n]) => `<button type="button" data-theme-pick="${v}" class="${themePref() === v ? "on" : ""}" aria-pressed="${themePref() === v}">${n}</button>`).join("")}</div></div>
      <div class="card"><h2 style="margin-top:0">Strength</h2><p>Lifts logged in Strength Tracker count toward your strength sessions here automatically.</p>
        <a class="btn secondary" href="${esc(cfg.STRENGTH_URL || "#")}">Open Strength Tracker</a></div>
      <p class="center"><button class="link" id="out">Sign out</button></p>`;

    app.querySelectorAll("[data-theme-pick]").forEach((b) => (b.onclick = () => {
      window.applyTheme(b.dataset.themePick);
      app.querySelectorAll("[data-theme-pick]").forEach((x) => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-pressed", on); });
    }));
    const conn = $("#conn");
    if (conn) conn.onclick = async () => {
      conn.disabled = true;
      try { const r = await callFn("strava-auth", { action: "start" }); location.href = r.url; }
      catch (e) { $("#serr").textContent = e.message; conn.disabled = false; }
    };
    const disc = $("#disc");
    if (disc) disc.onclick = async () => {
      disc.disabled = true;
      try { await callFn("strava-api", { action: "disconnect" }); await loadShared(); toast("Strava disconnected"); viewMe(); }
      catch (e) { $("#serr").textContent = e.message; disc.disabled = false; }
    };
    const subb = $("#sub");
    if (subb) subb.onclick = async () => {
      subb.disabled = true;
      try { await callFn("strava-api", { action: "subscribe" }); toast("Automatic sync is on"); }
      catch (e) { $("#serr").textContent = /already exists/i.test(e.message) ? "Automatic sync was already on." : e.message; }
      subb.disabled = false;
    };
    const calb = $("#calb");
    if (calb) calb.onclick = async () => {
      calb.disabled = true;
      try {
        const c = await calibrate();
        if (!c) { $("#cal").innerHTML = `<p class="note">Not enough runs in the last 8 weeks to suggest numbers (need at least 3). Tap Sync on the Activity page, or set them by hand.</p>`; }
        else {
          $("#cal").innerHTML = `<p class="note">From ${c.runs} runs in the last 8 weeks (Strava): about <b>${km1(c.weeklyKm)} km/week</b>. Suggested volume factor <b>${c.factor.toFixed(2)}</b>${c.easy ? `, easy pace <b>${mmss(c.easy)}/km</b> (median run pace + 15 s)` : ""}${c.threshold ? `, threshold pace about <b>${mmss(c.threshold)}/km</b> (fastest 5–21 km run)` : ""}. These are estimates: adjust, then Save.</p>`;
          const f = $("#set"); f.vf.value = c.factor.toFixed(2); if (c.easy) f.ep.value = mmss(c.easy); if (c.threshold) f.tp.value = mmss(c.threshold);
        }
      } catch (e) { fail(e, "calibrate"); }
      calb.disabled = false;
    };
    $("#set").onsubmit = async (ev) => {
      ev.preventDefault();
      const f = ev.target, vf = Number(String(f.vf.value).replace(",", "."));
      if (!(vf >= 0.3 && vf <= 1.5)) { $("#seterr").textContent = "Volume factor must be between 0.30 and 1.50."; return; }
      const ep = f.ep.value ? parsePace(f.ep.value) : null, tp = f.tp.value ? parsePace(f.tp.value) : null;
      if ((f.ep.value && !ep) || (f.tp.value && !tp)) { $("#seterr").textContent = "Write paces as min:sec, e.g. 6:30."; return; }
      const hrv = (v, lo, hi) => { const n = parseInt(v, 10); return n >= lo && n <= hi ? n : null; };
      const hrs = { max_hr: hrv(f.mh.value, 120, 230), lthr: hrv(f.lt.value, 100, 220), resting_hr: hrv(f.rh.value, 30, 100) };
      const row = { user_id: state.user.id, volume_factor: Math.round(vf * 100) / 100, easy_pace_s: ep, threshold_pace_s: tp, ...hrs,
        mds_distance: f.md.value ? Number(f.md.value) : null, calibrated_at: $("#cal").innerHTML ? new Date().toISOString() : st.calibrated_at || null, updated_at: new Date().toISOString() };
      let { error } = await sb.from("training_settings").upsert(row, { onConflict: "user_id" });
      if (error && missingSchema(error)) {
        delete row.max_hr; delete row.lthr; delete row.resting_hr;
        ({ error } = await sb.from("training_settings").upsert(row, { onConflict: "user_id" }));
        if (!error) toast("Saved, except heart-rate values: run calibration-setup.sql first");
      }
      if (error) { $("#seterr").textContent = error.message; return; }
      await loadShared(); toast("Plan settings saved");
    };
    $("#out").onclick = async () => { await sb.auth.signOut(); };
  }

  // ---------- calibration: monthly, 80/20 + Norwegian ----------
  const C = window.CALIB;
  const CAL_EVERY = 28; // days between automatic recalibrations
  const ACT_COLS = "user_id, sport_type, start_local, distance_m, moving_s, elev_gain_m, avg_hr, max_hr, avg_watts, weighted_watts, name";
  const OLD_COLS = "user_id, sport_type, start_local, distance_m, moving_s, elev_gain_m, avg_hr, name";
  const missingSchema = (e) => e && (/does not exist|schema cache|column/i.test(e.message || "") || ["42P01", "42703", "PGRST204", "PGRST205"].includes(e.code));
  const p2 = (s) => (s ? mmss(s) : "–");

  async function loadCalibData() {
    const from = addDays(todayStr(), -400);
    let a = await sb.from("activities").select(ACT_COLS).gte("start_local", from + "T00:00:00").eq("hidden_in_app", false).eq("deleted_in_strava", false).order("start_local");
    let schemaOk = true;
    if (a.error && missingSchema(a.error)) { schemaOk = false; a = await sb.from("activities").select(OLD_COLS).gte("start_local", from + "T00:00:00").eq("hidden_in_app", false).eq("deleted_in_strava", false).order("start_local"); }
    if (a.error) throw a.error;
    const ids = PLAN.sessions.filter((s) => s.d <= todayStr()).map((s) => s.id);
    const [l, t, e, c] = await Promise.all([
      sb.from("session_logs").select("*").in("session_id", ids.length ? ids : ["-"]),
      sb.from("test_results").select("*"),
      sb.from("entries").select("user_id, performed_on").gte("performed_on", addDays(todayStr(), -60)),
      sb.from("calibrations").select("*").order("taken_on"),
    ]);
    if (l.error) throw l.error;
    if (c.error && !missingSchema(c.error)) throw c.error;
    return { acts: a.data || [], logs: l.data || [], tests: t.data || [], entries: e.error ? [] : e.data || [], cals: c.error ? [] : c.data || [], schemaOk: schemaOk && !c.error };
  }

  function calibInput(uid, d, asOf) {
    const acts = d.acts.filter((a) => a.user_id === uid);
    const logs = d.logs.filter((l) => l.user_id === uid);
    const ss = sessionsFor(uid).filter((s) => s.d < asOf);
    const lifts = new Set(d.entries.filter((e) => e.user_id === uid).map((e) => e.performed_on));
    const { match } = matchUp(ss, acts.filter((a) => a.start_local.slice(0, 10) >= firstDay), lifts);
    const logMap = Object.fromEntries(logs.map((x) => [x.session_id, x]));
    const doneIds = ss.filter((s) => DONE_ST.includes(statusOf(s, logMap[s.id], match[s.id]))).map((s) => s.id);
    return { acts, logs, tests: d.tests.filter((t) => t.user_id === uid), settings: state.settings[uid] || {}, sessions: ss, doneIds, asOf };
  }
  const DONE_ST = ["done", "swapped", "auto"];

  // Month-end calibrations for the last 12 months plus today, so progress and the gap have a history from day one.
  function calibHistory(uid, d) {
    const today = todayStr(), out = [];
    const t = parseDay(today);
    const points = [];
    for (let m = 12; m >= 1; m--) { const e = new Date(t.getFullYear(), t.getMonth() - m + 1, 0); points.push(iso(e)); }
    points.push(today);
    let peakV = null;
    for (const asOf of points) {
      const c = C.compute({ ...calibInput(uid, d, asOf), peakV });
      if (c.thr) peakV = Math.max(peakV || 0, c.thr.v);
      if (c.vol.runs8 >= 3 || c.thr) out.push(c);
    }
    return out;
  }
  const compactZones = (c) => c && {
    asOf: c.asOf, thr: c.thr ? c.thr.pace : null, lthr: c.lthr ? c.lthr.v : null, hrMax: c.hrMax ? c.hrMax.v : null,
    easy: c.zones.run ? [c.zones.run[1].slow, c.zones.run[1].fast] : null, z2hr: c.zones.hr ? c.zones.hr[1].hi : null,
    subT: c.zones.norw && c.zones.norw.subT, short: c.zones.norw && c.zones.norw.short, medium: c.zones.norw && c.zones.norw.medium, long: c.zones.norw && c.zones.norw.long,
    easyCap: c.zones.norw && c.zones.norw.easyCap, readiness: c.readiness.score,
    tenK: c.thr ? Math.round(C.racePace(c.thr.v, 10)) : null, fiveK: c.thr ? Math.round(C.racePace(c.thr.v, 5)) : null,
    g: c.thr ? { v: c.thr.v, longFoot8: c.vol.longFoot8, footKm4: c.vol.footKm4 } : null,
  };
  const fromCompact = (z) => z && z.g && { thr: { v: z.g.v, pace: z.thr }, vol: { longFoot8: z.g.longFoot8, footKm4: z.g.footKm4 } };

  // Saves my calibration and applies paces and zones. The volume factor only changes when there's no setting yet;
  // otherwise it's offered on the Calibration page, capped at ±0.10 a month.
  async function saveMyCalibration(c, source) {
    const { error } = await sb.from("calibrations").upsert({ user_id: state.user.id, taken_on: todayStr(), source, metrics: c }, { onConflict: "user_id,taken_on" });
    if (error) throw error;
    const st = state.settings[state.user.id];
    const row = { user_id: state.user.id, zones: compactZones(c), calibrated_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    if (c.suggest.easy_pace_s) row.easy_pace_s = clamp3(c.suggest.easy_pace_s, 180, 1200);
    if (c.suggest.threshold_pace_s) row.threshold_pace_s = clamp3(c.suggest.threshold_pace_s, 150, 900);
    if (!st) row.volume_factor = c.suggest.volume_factor;
    const r = await sb.from("training_settings").upsert(row, { onConflict: "user_id" });
    if (r.error) throw r.error;
    await loadShared();
  }
  const clamp3 = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  let autoTried = false;
  async function maybeAutoCalibrate() {
    if (autoTried || !state.user || !state.me || !state.links[state.user.id]) return;
    autoTried = true;
    try {
      const last = await sb.from("calibrations").select("taken_on").eq("user_id", state.user.id).order("taken_on", { ascending: false }).limit(1);
      if (last.error) return; // table not set up yet; the Calibration page explains
      const lastOn = last.data && last.data[0] && last.data[0].taken_on;
      if (lastOn && daysTo(lastOn) > -CAL_EVERY) return;
      if (!lastOn) { try { await callFn("strava-api", { action: "sync", days: 365 }); } catch (_) {} } // first time: pull 12 months with HR and power
      const d = await loadCalibData();
      const hist = calibHistory(state.user.id, d);
      const cur = hist[hist.length - 1];
      if (!cur || cur.asOf !== todayStr()) return;
      await saveMyCalibration(cur, "auto");
      toast("Monthly recalibration done. See More → Calibration.");
    } catch (e) { console.warn("auto calibration", e); }
  }

  // Small line chart: SVG lines stretch with the width; dots and labels are HTML so they never distort.
  function lineChart(series, o) {
    const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort();
    if (xs.length < 2) return `<p class="sub">Not enough history yet for a trend.</p>`;
    const x0 = parseDay(xs[0]), x1 = parseDay(xs[xs.length - 1]);
    const X = (d) => ((parseDay(d) - x0) / (x1 - x0)) * 100;
    const yMax = o.yMax || Math.max(...series.flatMap((s) => s.points.map((p) => p.y))) * 1.1 || 1;
    const Y = (v) => 100 - (v / yMax) * 100;
    const grid = (o.grid || []).map((g) => `<line x1="0" x2="100" y1="${Y(g)}" y2="${Y(g)}" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join("");
    const bands = (o.bands || []).map((b) => `<rect x="0" width="100" y="${Y(b.hi)}" height="${Y(b.lo) - Y(b.hi)}" fill="${b.fill}" opacity=".18"/>`).join("");
    const lines = series.map((s) => `<polyline fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${s.points.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")}"/>`).join("");
    const dots = series.map((s) => s.points.map((p) => `<span class="dot" style="left:${X(p.x)}%;top:${Y(p.y)}%;background:${s.color}" title="${esc(s.name)} · ${esc(fmtDay(p.x, { month: "short", year: "numeric" }))}: ${esc(o.fmt ? o.fmt(p.y) : p.y)}"></span>`).join("")).join("");
    // End labels, nudged apart so two close lines don't print on top of each other.
    const lab = series.map((s) => { const p = s.points[s.points.length - 1]; return { s, p, top: Y(p.y) }; }).sort((a, b) => a.top - b.top);
    for (let i = 1; i < lab.length; i++) if (lab[i].top - lab[i - 1].top < 14) lab[i].top = lab[i - 1].top + 14;
    const ends = series.length <= 4 ? lab.map(({ s, p, top }) => `<span class="endlbl" style="top:${top}%">${esc(s.name)} ${esc(o.fmt ? o.fmt(p.y) : p.y)}</span>`).join("") : "";
    const gl = (o.grid || []).map((g) => `<span class="ylbl" style="top:${Y(g)}%">${esc(o.fmt ? o.fmt(g) : g)}</span>`).join("");
    const xl = [xs[0], xs[Math.floor(xs.length / 2)], xs[xs.length - 1]].map((d, i) => `<span style="left:${X(d)}%;transform:translateX(${i === 0 ? "0" : i === 2 ? "-100%" : "-50%"})">${esc(fmtDay(d, { month: "short", year: "2-digit" }))}</span>`).join("");
    return `<div class="lchart"><div class="plot"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${bands}${grid}${lines}</svg>${dots}${gl}<div class="ends">${ends}</div></div>
      <div class="wlabels">${xl}</div>
      ${series.length > 1 ? `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>` : ""}</div>`;
  }

  const zoneTable = (rows, head) => `<table class="cmp ztab"><thead><tr><th>Zone</th>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;

  async function viewCalibration() {
    app.innerHTML = `<p class="muted center pad">Working out everyone's numbers…</p>`;
    const d = await loadCalibData();
    const people = state.profiles.filter((p) => state.links[p.id] || state.settings[p.id] || p.id === state.user.id);
    const H = Object.fromEntries(people.map((p) => [p.id, calibHistory(p.id, d)]));
    const cur = (uid) => (H[uid].length && H[uid][H[uid].length - 1].asOf === todayStr() ? H[uid][H[uid].length - 1] : null);
    const lastSaved = (uid) => d.cals.filter((c) => c.user_id === uid).slice(-1)[0];
    const pair = people.length >= 2 ? [people[0], people[1]] : null;

    // Together
    let together = "";
    if (pair) {
      const g = C.gap(cur(pair[0].id), cur(pair[1].id));
      const months = H[pair[0].id].map((c) => c.asOf).filter((x) => H[pair[1].id].some((c) => c.asOf === x));
      const gpts = months.map((x) => ({ x, y: (C.gap(H[pair[0].id].find((c) => c.asOf === x), H[pair[1].id].find((c) => c.asOf === x)) || {}).index })).filter((p) => p.y != null);
      if (g) {
        const fast = g.fastIsA ? pair[0] : pair[1], slow = g.fastIsA ? pair[1] : pair[0];
        const lvlTxt = { close: "Close: you can share most sessions.", manageable: "Manageable: share easy and long sessions at the slower pace; keep quality sessions separate.", wide: "Wide: train mostly apart at your own zones, and do one long session a week together." }[g.level];
        together = `<div class="card key"><h2 style="margin-top:0">Together gap</h2>
          <div class="stats">
            <div class="stat"><span class="sub">Gap index (lower is easier)</span><b>${g.index}</b><span class="sub">${esc(g.level)}</span></div>
            <div class="stat"><span class="sub">Threshold pace gap</span><b>${g.thrGapS} s/km</b><span class="sub">${esc(slow.display_name)} ${g.speedGapPct}% slower</span></div>
            <div class="stat"><span class="sub">Endurance gap</span><b>${g.endGapPct}%</b><span class="sub">longest run/hike, 8 wk</span></div>
            <div class="stat"><span class="sub">Volume gap</span><b>${g.volGapPct}%</b><span class="sub">run + hike km, 4 wk</span></div>
          </div>
          <p>${esc(lvlTxt)}</p>
          <p class="note">Shared pace: <b>${mmss(g.togetherPace)}/km</b>, the middle of ${esc(slow.display_name)}'s 80/20 zone 2. For ${esc(fast.display_name)} that's zone <b>${esc(g.fastZoneAtTogether || "?")}</b>${g.fastZoneAtTogether === "below 1" ? ", recovery-level: count those sessions as easy and keep separate quality days" : ""}. In Peru you'll move at the slower person's sustainable pace, so ${esc(slow.display_name)}'s aerobic base and ${esc(fast.display_name)}'s patience both matter.</p>
          <h3>Gap over the last 12 months</h3>
          ${lineChart([{ name: "Gap index", color: "var(--accent)", points: gpts }], { yMax: Math.max(30, ...gpts.map((p) => p.y)) * 1.1, grid: Math.max(...gpts.map((p) => p.y)) > 30 ? [8, 15, 30] : [8, 15], bands: [{ lo: 0, hi: 8, fill: "var(--good)" }], fmt: (v) => Math.round(v) })}
          <p class="sub">Index = 50% threshold-speed gap + 30% endurance gap + 20% volume gap. Under 8 close, 8–15 manageable, over 15 wide. My heuristic, not a published scale. Shaded band = close.</p></div>`;
      } else together = `<div class="card"><h2 style="margin-top:0">Together gap</h2><p>Needs a threshold estimate for both of you: Strava connected with at least 4 runs with heart rate in the last 8 weeks, or a 10 km test result.</p></div>`;
    }

    // Readiness trend
    const rSeries = people.map((p) => ({ name: p.display_name, color: personColor(p.id), points: H[p.id].filter((c) => c.readiness.score != null).map((c) => ({ x: c.asOf, y: c.readiness.score })) })).filter((s) => s.points.length);
    const thrSeries = people.map((p) => ({ name: p.display_name, color: personColor(p.id), points: H[p.id].filter((c) => c.thr).map((c) => ({ x: c.asOf, y: Math.round(3600 / c.thr.pace * 10) / 10 })) })).filter((s) => s.points.length);

    const personBlock = (p) => {
      const c = cur(p.id), mine = p.id === state.user.id, st = state.settings[p.id] || {}, saved = lastSaved(p.id);
      if (!c) return `<div class="card"><h2 style="margin-top:0"><span class="swatch" style="background:${personColor(p.id)}"></span>${esc(p.display_name)}</h2><p>Not enough data yet: connect Strava and log a few runs.</p></div>`;
      const z = c.zones, nw = z.norw;
      const prev3 = H[p.id].find((x) => x.asOf <= addDays(todayStr(), -85) && x.eff);
      const effTrend = c.eff && prev3 ? Math.round((c.eff.v / prev3.eff.v - 1) * 100) : null;
      const rows = [];
      for (let i = 0; i < 7; i++) {
        const zr = z.run && z.run[i], zh = z.hr && z.hr[i], zb = z.bike && z.bike[i];
        const name = (zr || zh || zb || {}).z; if (!name) continue;
        const gray = name === "X" || name === "Y";
        rows.push(`<tr class="${gray ? "gray" : ""}"><th>${name}${gray ? " <span class='sub'>avoid</span>" : ""}</th><td>${zr ? (zr.fast ? `${mmss(zr.fast)}–${mmss(zr.slow)}` : `< ${mmss(zr.slow)}`) : "–"}</td><td>${zh ? (zh.hi ? `${zh.lo}–${zh.hi}` : `> ${zh.lo}`) : "–"}</td>${z.bike ? `<td>${zb.hi ? `${zb.lo}–${zb.hi}` : `> ${zb.lo}`}</td>` : ""}</tr>`);
      }
      const intens = c.intensity ? `<div class="mix" role="img" aria-label="Intensity split"><i style="flex:${c.intensity.low};background:var(--sea)" title="Low ${Math.round(c.intensity.low * 100)}%"></i><i style="flex:${c.intensity.mid};background:var(--s4)" title="Moderate ${Math.round(c.intensity.mid * 100)}%"></i><i style="flex:${c.intensity.high};background:var(--accent)" title="High ${Math.round(c.intensity.high * 100)}%"></i></div>
        <div class="legend"><span><i style="background:var(--sea)"></i>Low (zones 1–2) ${Math.round(c.intensity.low * 100)}%</span><span><i style="background:var(--s4)"></i>Moderate (X–3) ${Math.round(c.intensity.mid * 100)}%</span><span><i style="background:var(--accent)"></i>High (Y–5) ${Math.round(c.intensity.high * 100)}%</span></div>
        <p class="sub">Last 4 weeks, ${c.intensity.minutes} min, by ${esc(c.intensity.method)} on whole-activity averages (intervals get under-counted as moderate). Target: about 80% low.</p>` : `<p class="sub">No heart-rate or pace data in the last 4 weeks.</p>`;
      const sugg = mine ? (() => {
        const diffs = [];
        if (c.suggest.volume_factor !== Number(st.volume_factor || 1)) diffs.push(`volume factor ${Number(st.volume_factor || 1).toFixed(2)} → <b>${c.suggest.volume_factor.toFixed(2)}</b>`);
        if (c.suggest.easy_pace_s && c.suggest.easy_pace_s !== st.easy_pace_s) diffs.push(`easy pace ${p2(st.easy_pace_s)} → <b>${mmss(c.suggest.easy_pace_s)}</b>`);
        if (c.suggest.threshold_pace_s && c.suggest.threshold_pace_s !== st.threshold_pace_s) diffs.push(`threshold pace ${p2(st.threshold_pace_s)} → <b>${mmss(c.suggest.threshold_pace_s)}</b>`);
        return diffs.length ? `<div class="note">Today's calibration suggests: ${diffs.join(", ")}. Paces update automatically each month; the volume factor moves at most ±0.10 a month, and only when you tap Apply.
          <div class="row" style="margin-top:8px"><button class="sea" id="applyvf">Apply all</button></div></div>` : `<p class="sub">Your plan settings match today's calibration.</p>`;
      })() : "";
      return `<div class="card"><div class="spread"><h2 style="margin:0"><span class="swatch" style="background:${personColor(p.id)}"></span>${esc(p.display_name)}</h2>
          <span class="sub">${saved ? `last saved ${esc(fmtDay(saved.taken_on, { month: "short", day: "numeric" }))} · next ~${esc(fmtDay(addDays(saved.taken_on, CAL_EVERY), { month: "short", day: "numeric" }))}` : "never saved"}</span></div>
        <div class="stats" style="margin-top:10px">
          <div class="stat"><span class="sub">MDS readiness</span><b>${c.readiness.score ?? "–"}<small>/100</small></b>${c.readiness.score != null ? `<div class="bar"><i style="width:${c.readiness.score}%"></i></div>` : ""}</div>
          <div class="stat"><span class="sub">Threshold pace</span><b>${c.thr ? mmss(c.thr.pace) : "–"}</b><span class="sub">12-mo best ${p2(c.peakPace)}</span></div>
          <div class="stat"><span class="sub">LTHR · max HR</span><b>${c.lthr ? c.lthr.v : "–"} · ${c.hrMax ? c.hrMax.v : "–"}</b><span class="sub">bpm</span></div>
          <div class="stat"><span class="sub">Aerobic efficiency</span><b>${c.eff ? c.eff.v.toFixed(2) : "–"}</b><span class="sub">m per heartbeat, easy runs${effTrend != null ? ` · ${effTrend >= 0 ? "+" : ""}${effTrend}% vs 3 mo` : ""}</span></div>
        </div>
        <details class="src"><summary class="sub">Where these numbers come from</summary><ul class="sub">
          <li>Threshold pace: ${esc(c.thr ? c.thr.src : "not enough data")}</li><li>LTHR: ${esc(c.lthr ? c.lthr.src : "not enough data. Enter it on Me, or do a 20-min test")}</li>
          <li>Max HR: ${esc(c.hrMax ? c.hrMax.src : "unknown")}</li><li>Bike FTP: ${esc(c.ftp ? `${c.ftp.v} W, ${c.ftp.src}` : "no power data; Jan 8 test")}</li>
          <li>Swim: ${esc(c.swim ? `${mmss(c.swim.v)}/100 m, ${c.swim.src}` : "no swims; Jan 9 test")}</li>
          <li>Inputs: ${c.inputs.activities} activities in 12 months, ${c.inputs.runs16} runs in 16 weeks (${c.inputs.withHr} with HR)${c.inputs.tests.length ? `, tests: ${esc(c.inputs.tests.join(", "))}` : ""}.</li></ul></details>
        ${sugg}
        <h3 style="margin-top:14px">80/20 zones</h3>
        ${z.run || z.hr ? zoneTable(rows, ["Run pace /km", "Run HR", ...(z.bike ? ["Bike W"] : [])]) : `<p class="sub">Needs a threshold pace or LTHR.</p>`}
        <p class="sub">Easy days: zones 1–2${z.hr ? ` (HR under ${z.hr[1].hi})` : ""}. Fitzgerald's rule: about 80% of time in zones 1–2, and stay out of X and Y.</p>
        ${nw ? `<h3 style="margin-top:14px">Norwegian sub-threshold</h3>
        <div class="stats">
          <div class="stat"><span class="sub">Sub-threshold HR</span><b>${nw.subT ? `${nw.subT[0]}–${nw.subT[1]}` : "–"}</b><span class="sub">80–87% max HR, capped under LTHR${nw.subTasLTHR ? ` · ${nw.subTasLTHR[0]}–${nw.subTasLTHR[1]}% LTHR` : ""}</span></div>
          <div class="stat"><span class="sub">Short reps · 8–12 × 3 min</span><b>${p2(nw.short)}</b><span class="sub">≈ 15K pace, 60 s rest</span></div>
          <div class="stat"><span class="sub">Medium · 4–6 × 6 min</span><b>${p2(nw.medium)}</b><span class="sub">≈ half pace, 60–90 s</span></div>
          <div class="stat"><span class="sub">Long · 3–4 × 10 min</span><b>${nw.long ? `${mmss(nw.long[0])}–${mmss(nw.long[1])}` : "–"}</b><span class="sub">≈ 30K–marathon pace</span></div>
        </div>
        <p class="sub">Easy runs under ${nw.easyCap || "–"} bpm (70% max HR), long run ${nw.longRun ? `${nw.longRun[0]}–${nw.longRun[1]}` : "–"} bpm. Heart rate is the cap: if pace and HR disagree (heat, sand, pack), follow HR. In 80/20 terms this band sits in upper zone 2 to zone X/3, so it counts toward your 20%.</p>` : ""}
        <h3 style="margin-top:14px">Intensity split</h3>${intens}
        ${c.rpeEasy != null ? `<p class="sub">From RPE logs: ${Math.round(c.rpeEasy * 100)}% of ${c.rpeN} sessions at RPE ≤ 4.</p>` : ""}
        <h3 style="margin-top:14px">Readiness breakdown</h3>
        <ul class="list">${c.readiness.parts.map((x) => `<li><div class="item"><span style="flex:1"><div>${esc(x.label)}</div>${x.v != null ? `<div class="bar"><i style="width:${Math.min(100, (x.v / x.target) * 100)}%"></i></div>` : ""}</span>
          <span class="sub" style="white-space:nowrap">${x.v == null ? "no data" : x.unit === "share" ? `${Math.round(x.v * 100)}% / ${Math.round(x.target * 100)}%` : x.unit === "ratio" ? `${Math.round(x.v * 100)}%` : `${km1(x.v)} / ${km1(x.target)} ${x.unit}`} · ${x.w} pts</span></div></li>`).join("")}</ul>
      </div>`;
    };

    app.innerHTML = `<div class="pagehead"><div><a class="eyebrow" href="#/more" style="text-decoration:none">‹ More</a><h1>Calibration</h1></div></div>
      <p class="sub">Recalibrates automatically every ${CAL_EVERY} days when each of you opens the app, from Strava (12 months), test results, RPE and anything entered on Me. Zones follow 80/20 Endurance; quality sessions use Norwegian sub-threshold targets.</p>
      ${!d.schemaOk ? `<div class="note"><b>One-time setup needed:</b> run <code>supabase/calibration-setup.sql</code> in Supabase → SQL Editor. Until then the numbers show here but aren't saved, and heart-rate maximum and power aren't stored.</div>` : ""}
      <div class="row"><button id="recal">Recalibrate me now</button>${state.links[state.user.id] ? `<button class="secondary" id="pull">Load 12 months from Strava</button>` : ""}</div>
      ${together}
      <div class="card"><h2 style="margin-top:0">MDS readiness over time</h2>
        ${rSeries.length ? lineChart(rSeries, { yMax: 100, grid: [25, 50, 75], fmt: (v) => Math.round(v) }) : `<p class="sub">No data yet.</p>`}
        <p class="sub">Score out of 100 against race-ready references: longest run/hike vs 43 km (30 pts), weekly run + hike km vs 55 km × your volume factor (25), consistency (15), threshold vs your 12-month best (20), easy share vs 80% (10). Month-end values are rebuilt from Strava, so the history is there from day one.</p>
        <h3>Threshold speed (km/h)</h3>
        ${thrSeries.length ? lineChart(thrSeries, { grid: [], fmt: (v) => v.toFixed(1) }) : `<p class="sub">No data yet.</p>`}</div>
      ${people.map(personBlock).join("")}
      <details class="card"><summary><b>Methods and sources</b></summary>
        <p class="sub"><b>80/20 Endurance (Matt Fitzgerald):</b> run HR zones as % of LTHR (1: 72–81, 2: 81–90, X: 90–95, 3: 95–100, Y: 100–102, 4: 102–105, 5: >105); pace zones as % of threshold speed (1: 60–76, 2: 76–87, X: 87–93, 3: 93–100, Y: 100–102, 4: 102–115, 5: >115); bike as % of FTP. Threshold from the 20-min test, a recent race, or here from Strava. Source: 8020endurance.com zone calculator.</p>
        <p class="sub"><b>Norwegian method, "singles" version:</b> 2–3 sub-threshold sessions a week at about 80–87% max HR, everything else easy (under ~70% max HR). Short reps at ~15K pace, medium at half pace, long at 30K–marathon pace. The elite version uses lactate (about 2–3 mmol/L) and two sessions a day; we use heart rate. Sources: Polar's sub-threshold guide; Fitzgerald on TrainingPeaks.</p>
        <p class="sub"><b>Estimates I made:</b> threshold from Strava uses heart-rate reserve scaling of easy and steady runs (or Riegel's formula on your best run); LTHR from your hardest 20–75 min run; the readiness weights and gap index are my own scoring. Tests (Jan 8–9, mid-March) replace the estimates as soon as you enter them on Races.</p></details>`;

    $("#recal").onclick = async (ev) => {
      ev.target.disabled = true;
      try { const c = cur(state.user.id); if (!c) throw new Error("Not enough data to calibrate yet."); if (!d.schemaOk) throw new Error("Run calibration-setup.sql first."); await saveMyCalibration(c, "manual"); toast("Calibration saved"); viewCalibration(); }
      catch (e) { fail(e, "recal"); ev.target.disabled = false; }
    };
    const pull = $("#pull");
    if (pull) pull.onclick = async () => { pull.disabled = true; try { const r = await callFn("strava-api", { action: "sync", days: 365 }); toast(`Loaded ${r.count} activities`); viewCalibration(); } catch (e) { fail(e, "pull"); pull.disabled = false; } };
    const ap = $("#applyvf");
    if (ap) ap.onclick = async () => {
      const c = cur(state.user.id);
      const row = { user_id: state.user.id, volume_factor: c.suggest.volume_factor, updated_at: new Date().toISOString() };
      if (c.suggest.easy_pace_s) row.easy_pace_s = c.suggest.easy_pace_s;
      if (c.suggest.threshold_pace_s) row.threshold_pace_s = c.suggest.threshold_pace_s;
      const { error } = await sb.from("training_settings").upsert(row, { onConflict: "user_id" });
      if (error) return fail(error, "apply");
      await loadShared(); toast("Plan settings updated"); viewCalibration();
    };
  }

  // ---------- overview: the big picture for everyone ----------
  const SEASON_END = "2027-12-04";
  const DONE = ["done", "swapped", "auto"];
  const SPORT_ORDER = ["Run", "Bike", "Swim", "Strength", "Hike", "Other"];
  const SPORT_VAR = { Run: "--s1", Bike: "--s2", Swim: "--s3", Strength: "--s4", Hike: "--muted", Other: "--line" };

  function seasonTimeline(today) {
    const a = parseDay(firstDay), z = parseDay(SEASON_END), span = z - a;
    const x = (s) => Math.max(0, Math.min(100, ((parseDay(s) - a) / span) * 100));
    const segs = PLAN.phases.map((p, i) => `<rect x="${x(p.a)}%" y="18" width="${Math.max(0.3, x(addDays(p.b, 1)) - x(p.a) - 0.3)}%" height="16" rx="3" fill="var(--accent)" opacity="${[0.85, 0.6, 0.2, 0.45, 0.75, 0.3][i] || 0.4}"><title>${esc(p.n)}: ${esc(fmtDay(p.a))} – ${esc(fmtDay(p.b))}</title></rect>`).join("");
    const race = `<rect x="${x("2027-11-27")}%" y="18" width="${100 - x("2027-11-27")}%" height="16" rx="3" fill="var(--sea)"><title>MDS 120 Peru, Nov 27 – Dec 4</title></rect>`;
    const marks = PLAN.races.map((r) => `<g><line x1="${x(r.d)}%" x2="${x(r.d)}%" y1="36" y2="44" stroke="var(--text)" stroke-width="2"/><title>${esc(r.n)} · ${esc(fmtDay(r.d))}</title></g>`).join("");
    const t = today < firstDay ? null : x(today);
    const now = t == null ? "" : `<line x1="${t}%" x2="${t}%" y1="10" y2="40" stroke="var(--text)" stroke-width="2"/><text x="${t}%" y="8" text-anchor="${t > 85 ? "end" : t < 10 ? "start" : "middle"}" font-size="11" font-weight="700" fill="var(--text)">Today</text>`;
    const lbl = (s, txt, anchor) => `<text x="${x(s)}%" y="12" text-anchor="${anchor}" font-size="11" fill="var(--muted)">${esc(txt)}</text>`;
    return `<svg class="timeline" width="100%" height="46" role="img" aria-label="Season timeline from ${esc(fmtDay(firstDay))} to Dec 4, 2027">
      ${segs}${race}${marks}${now}</svg>
      <svg class="timeline" width="100%" height="16" aria-hidden="true">${lbl(firstDay, "Dec 7", "start")}${lbl("2027-05-30", "Half May 30", "middle")}${lbl(SEASON_END, "MDS Nov 27", "end")}</svg>`;
  }

  function weeklyChart(weeks, color) {
    const W = 100, H = 110, top = 8, base = 88;
    const max = Math.max(10, ...weeks.map((w) => Math.max(w.plan, w.act))) * 1.1;
    const n = weeks.length, slot = W / n, bw = slot * 0.62;
    const y = (v) => base - ((base - top) * v) / max;
    const gridV = max > 60 ? 20 : 10;
    let grid = "";
    for (let g = gridV; g < max; g += gridV) grid += `<line x1="0" x2="${W}" y1="${y(g)}" y2="${y(g)}" stroke="var(--line)" stroke-width="0.4" vector-effect="non-scaling-stroke"/>`;
    const bars = weeks.map((w, i) => {
      const cx = i * slot + (slot - bw) / 2;
      const plan = w.plan ? `<rect x="${cx}" y="${y(w.plan)}" width="${bw}" height="${base - y(w.plan)}" rx="1" fill="none" stroke="var(--muted)" stroke-width="1.2" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/>` : "";
      const act = w.act ? `<rect x="${cx + bw * 0.18}" y="${y(w.act)}" width="${bw * 0.64}" height="${Math.max(0.5, base - y(w.act))}" rx="1" fill="${color}" ${w.future ? 'opacity=".35"' : ""}/>` : "";
      const hit = `<rect x="${i * slot}" y="0" width="${slot}" height="${base}" fill="transparent"><title>Week of ${esc(fmtDay(w.start, { month: "short", day: "numeric" }))}: ${km1(w.act)} km run (Strava + logs)${w.plan ? ` · plan ${km1(w.plan)} km` : " · before plan / not loaded"}</title></rect>`;
      return plan + act + (w.current ? `<rect x="${i * slot}" y="${base + 1}" width="${slot}" height="2" fill="var(--text)"/>` : "") + hit;
    }).join("");
    const labels = weeks.map((w, i) => (i % 2 === 0 || n <= 8 ? `<span style="left:${((i + 0.5) / n) * 100}%">${esc(fmtDay(w.start, { month: "short", day: "numeric" }))}</span>` : "")).join("");
    return `<div class="wchart"><svg viewBox="0 0 ${W} ${H - 16}" preserveAspectRatio="none" width="100%" height="120" role="img" aria-label="Weekly run km, actual vs plan">${grid}${bars}</svg>
      <div class="wlabels">${labels}</div>
      <div class="legend"><span><i style="background:${color}"></i>Actual run km</span><span><i class="dash"></i>Plan</span><span class="sub">Gridlines every ${gridV} km</span></div></div>`;
  }

  function personPicture(uid, d) {
    const today = todayStr();
    const ss = sessionsFor(uid);
    const logs = Object.fromEntries(d.logs.filter((l) => l.user_id === uid).map((l) => [l.session_id, l]));
    const acts = d.acts.filter((a) => a.user_id === uid);
    const lifts = new Set(d.entries.filter((e) => e.user_id === uid).map((e) => e.performed_on));
    const inPlan = acts.filter((a) => a.start_local.slice(0, 10) >= firstDay);
    const { match } = matchUp(ss.filter((s) => s.d <= today), inPlan, lifts);
    const stOf = (s) => statusOf(s, logs[s.id], match[s.id]);
    const due = ss.filter((s) => s.d < today || (s.d === today && DONE.includes(stOf(s))));
    const done = due.filter((s) => DONE.includes(stOf(s)));
    const keyDue = due.filter((s) => s.tag === "KEY"), keyDone = keyDue.filter((s) => DONE.includes(stOf(s)));
    const runKm = (a) => (catOfSport(a.sport_type) === "Run" ? (a.distance_m || 0) / 1000 : 0);
    // Run km per week: Strava runs + manual km on run sessions with no Strava match.
    const manualRun = (from, to) => ss.filter((s) => s.sp === "Run" && s.d >= from && s.d <= to && !(match[s.id] && match[s.id].distance_m) && logs[s.id] && logs[s.id].km != null).reduce((t, s) => t + Number(logs[s.id].km), 0);
    const actRun = (from, to) => acts.filter((a) => { const k = a.start_local.slice(0, 10); return k >= from && k <= to; }).reduce((t, a) => t + runKm(a), 0) + manualRun(from, to);
    const planRun = (from, to) => ss.filter((s) => s.d >= from && s.d <= to).reduce((t, s) => t + (s.km || 0), 0);

    const curW = monday(today);
    const weeks = [];
    for (let w = addDays(monday(firstDay), -28); w <= monday(lastDay); w = addDays(w, 7)) {
      const e = addDays(w, 6);
      weeks.push({ start: w, plan: planRun(w, e), act: w <= today ? actRun(w, e < today ? e : today) : 0, current: w === curW, future: w > today });
    }
    const wkEnd = addDays(curW, 6), wkSs = ss.filter((s) => s.d >= curW && s.d <= wkEnd);
    const isDone = (s) => s.d <= today && DONE.includes(stOf(s));
    const thisWeek = { n: wkSs.length, done: wkSs.filter(isDone).length, keyN: wkSs.filter((s) => s.tag === "KEY").length, keyD: wkSs.filter((s) => s.tag === "KEY" && isDone(s)).length,
      actKm: actRun(curW, today < wkEnd ? today : wkEnd), planKm: planRun(curW, wkEnd), next: ss.find((s) => s.d > today || (s.d === today && !isDone(s))) };
    const runToDate = today >= firstDay ? actRun(firstDay, today) : 0;
    const planToDate = planRun(firstDay, addDays(today, -1)) + due.filter((s) => s.d === today).reduce((t, s) => t + (s.km || 0), 0);
    const from28 = addDays(today, -27);
    const last28 = acts.filter((a) => a.start_local.slice(0, 10) >= from28);
    const avg4 = actRun(from28, today) / 4;
    const longest = (cat, list) => list.filter((a) => catOfSport(a.sport_type) === cat).reduce((m, a) => (a.distance_m > (m ? m.distance_m : 0) ? a : m), null);
    const longRun = longest("Run", last28), longHike = longest("Hike", acts);
    const nextLong = ss.find((s) => s.d >= today && s.sp === "Run" && /long/i.test(s.ti));
    const mix = {};
    for (const a of last28) { const c = catOfSport(a.sport_type); mix[c] = (mix[c] || 0) + (a.moving_s || 0) / 3600; }
    for (const s of ss) if (s.sp === "Strength" && s.d >= from28 && s.d <= today && match[s.id] && match[s.id].lifts && !last28.some((a) => a.start_local.slice(0, 10) === s.d && catOfSport(a.sport_type) === "Strength")) mix.Strength = (mix.Strength || 0) + s.min / 60;
    const mixTotal = Object.values(mix).reduce((t, v) => t + v, 0);
    const rpes = Object.values(logs).filter((l) => l.rpe && l.updated_at && l.updated_at.slice(0, 10) >= from28).map((l) => l.rpe);
    const tests = d.tests.filter((t) => t.user_id === uid && t.result);
    const kitRows = d.kit.filter((k) => k.user_id === uid);
    const removed = new Set(kitRows.filter((k) => k.removed).map((k) => k.item_key));
    const builtIn = Object.entries(PLAN.kit).flatMap(([g, arr]) => arr.map((n) => g + "|" + n)).filter((k) => !removed.has(k));
    const custom = kitRows.filter((k) => k.item_key.startsWith("custom:") && !k.removed);
    const kitTot = builtIn.length + custom.length, kitOk = kitRows.filter((k) => k.checked && !k.removed).length;

    // Gaps and flags, most serious first.
    const flags = [];
    const st = state.settings[uid];
    if (!state.links[uid]) flags.push(["red", "Strava not connected: nothing syncs, so every number here stays empty.", "#/me"]);
    if (st && st.zones && daysTo(st.zones.asOf) < -CAL_EVERY - 7) flags.push(["info", `Last calibration ${fmtDay(st.zones.asOf)}: it refreshes next time they open the app.`, "#/calibration"]);
    if (!st) flags.push(["amber", "Plan not calibrated: still on the default ×1.00 volume and no paces. Me → Suggest from my Strava.", "#/me"]);
    else if (!st.mds_distance) flags.push(["info", "MDS distance (70 / 100 / 120 km) not chosen yet. The October pack rehearsal is the go/no-go.", "#/me"]);
    const from14 = addDays(today, -14);
    const recent = due.filter((s) => s.d >= from14);
    const missedKey = recent.filter((s) => s.tag === "KEY" && !DONE.includes(stOf(s)));
    if (missedKey.length >= 2) flags.push(["red", `${missedKey.length} KEY sessions missed in the last 2 weeks (${missedKey.map((s) => `${esc(s.ti)} ${esc(fmtDay(s.d, { month: "short", day: "numeric" }))}`).join(", ")}). Don't make them up; protect the next ones.`, "#/week"]);
    else if (missedKey.length === 1) flags.push(["amber", `1 KEY session missed in the last 2 weeks: ${esc(missedKey[0].ti)} (${esc(fmtDay(missedKey[0].d))}).`, `#/?d=${missedKey[0].d}`]);
    for (const sp of ["Run", "Bike", "Swim", "Strength"]) {
      const planned = recent.filter((s) => s.sp === sp);
      if (planned.length && !planned.some((s) => DONE.includes(stOf(s)))) flags.push(["amber", `No ${sp.toLowerCase()} done in the last 2 weeks (${planned.length} planned).`, "#/week"]);
    }
    const lastW = addDays(curW, -7);
    if (lastW >= monday(firstDay)) {
      const p = planRun(lastW, addDays(lastW, 6)), a = actRun(lastW, addDays(lastW, 6));
      if (p && a > p * 1.15) flags.push(["amber", `Last week's running was ${km1(a)} km vs ${km1(p)} planned (+${Math.round((a / p - 1) * 100)}%). Watch calves and Achilles.`, "#/week"]);
    }
    for (const t of PLAN.tests) {
      const r = d.tests.find((x) => x.user_id === uid && x.test_id === t.id && x.result);
      if (!r && t.d < today) flags.push(["amber", `${esc(t.n)} was due ${esc(fmtDay(t.d))}: no result entered.`, "#/races"]);
    }
    if (rpes.length >= 4) {
      const easy = rpes.filter((r) => r <= 5).length / rpes.length;
      if (easy < 0.7) flags.push(["amber", `Only ${Math.round(easy * 100)}% of logged sessions in the last 4 weeks were RPE ≤ 5 (target ≈ 80% easy). Estimate from your RPE logs.`, "#/week"]);
    }

    return { uid, ss, due, done, keyDue, keyDone, weeks, thisWeek, runToDate, planToDate, avg4, longRun, longHike, nextLong, mix, mixTotal, rpes, tests, kitTot, kitOk, flags };
  }

  function calibCard(people) {
    const zs = people.map((p) => ({ p, z: (state.settings[p.id] || {}).zones }));
    const any = zs.some((x) => x.z);
    let gapTxt = "";
    if (zs.length >= 2 && zs[0].z && zs[1].z) {
      const g = C.gap(fromCompact(zs[0].z), fromCompact(zs[1].z));
      if (g) gapTxt = `<div class="stat"><span class="sub">Together gap</span><b>${g.index}</b><span class="sub">${esc(g.level)} · ${g.thrGapS} s/km at threshold</span></div>`;
    }
    return `<a class="card cardlink" href="#/calibration"><div class="spread"><h2 style="margin:0">Calibration</h2><span class="sub">80/20 + Norwegian ›</span></div>
      ${any ? `<div class="stats" style="margin-top:10px">${zs.map(({ p, z }) => `<div class="stat"><span class="sub"><span class="swatch" style="background:${personColor(p.id)}"></span>${esc(p.display_name)} · readiness</span><b>${z && z.readiness != null ? z.readiness : "–"}<small>/100</small></b><span class="sub">${z ? `threshold ${p2(z.thr)}/km · ${esc(fmtDay(z.asOf, { month: "short", day: "numeric" }))}` : "not calibrated yet"}</span></div>`).join("")}${gapTxt}</div>`
        : `<p>Not calibrated yet. Open it to work out zones, readiness and the gap between you.</p>`}</a>`;
  }

  async function viewOverview() {
    app.innerHTML = `<p class="muted center pad">Loading…</p>`;
    const today = todayStr();
    const from = addDays(monday(firstDay), -56);
    const to = today < from ? from : today;
    const ids = PLAN.sessions.filter((s) => s.d <= to).map((s) => s.id);
    const [l, a, e, t, k] = await Promise.all([
      sb.from("session_logs").select("*").in("session_id", ids.length ? ids : ["-"]),
      sb.from("activities").select("user_id, sport_type, start_local, distance_m, moving_s, name").gte("start_local", from + "T00:00:00").lte("start_local", to + "T23:59:59")
        .eq("hidden_in_app", false).eq("deleted_in_strava", false).order("start_local"),
      sb.from("entries").select("user_id, performed_on").gte("performed_on", from).lte("performed_on", to),
      sb.from("test_results").select("*"),
      sb.from("kit_items").select("user_id, item_key, checked, removed"),
    ]);
    for (const r of [l, a, t, k]) if (r.error) throw r.error;
    const d = { logs: l.data || [], acts: a.data || [], entries: e.error ? [] : e.data || [], tests: t.data || [], kit: k.data || [] };
    const people = state.profiles.filter((p) => p.id === state.user.id || state.settings[p.id] || state.links[p.id] || d.logs.some((x) => x.user_id === p.id) || d.acts.some((x) => x.user_id === p.id));
    const pics = people.map((p) => ({ p, s: personPicture(p.id, d) }));

    const totalDays = daysTo(SEASON_END) - daysTo(firstDay) + 1;
    const dayN = today < firstDay ? 0 : Math.min(totalDays, 1 - daysTo(firstDay));
    const ph = phaseOf(today);
    const mds = PLAN.races.find((r) => r.a);
    const weekN = today < firstDay ? 0 : Math.floor((parseDay(today) - parseDay(monday(firstDay))) / 6048e5) + 1;
    const upcoming = [
      ...PLAN.races.map((r) => ({ d: r.d, n: r.n, s: r.est ? "date estimated" : "" })),
      ...PLAN.tests.filter((x) => !PLAN.races.some((r) => r.d === x.d)).map((x) => ({ d: x.d, n: x.n, s: "test" })),
      ...PLAN.phases.map((p) => ({ d: p.a, n: `${p.n} starts`, s: "" })),
      { d: addDays(lastDay, 1), n: "Phase 2 sessions needed in the app", s: `loaded only through ${fmtDay(lastDay)}` },
      ...people.filter((p) => (state.settings[p.id] || {}).zones).map((p) => ({ d: addDays(state.settings[p.id].zones.asOf, CAL_EVERY), n: `${p.display_name}: monthly recalibration`, s: "automatic when they open the app" })),
    ].filter((x) => x.d >= today).sort((x, y) => (x.d < y.d ? -1 : 1)).slice(0, 6);

    const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
    const meter = (a, b, over) => `<div class="bar"><i class="${over ? "over" : ""}" style="width:${b ? Math.min(100, (a / b) * 100) : 0}%"></i></div>`;
    const showPics = ovWho === "both" ? pics : pics.filter(({ p }) => p.id === ovWho);
    const shown = showPics.length ? showPics : pics;

    const personCard = ({ p, s }) => {
      const color = personColor(p.id);
      const started = today >= firstDay;
      const mixBar = s.mixTotal ? `<div class="mix" role="img" aria-label="Training time by sport, last 4 weeks">${SPORT_ORDER.filter((c) => s.mix[c]).map((c) => `<i style="flex:${s.mix[c]};background:var(${SPORT_VAR[c]})" title="${c}: ${km1(s.mix[c])} h"></i>`).join("")}</div>
        <div class="legend">${SPORT_ORDER.filter((c) => s.mix[c]).map((c) => `<span><i style="background:var(${SPORT_VAR[c]})"></i>${c} ${km1(s.mix[c])} h</span>`).join("")}</div>` : `<p class="sub">No activities in the last 4 weeks.</p>`;
      const ladder = s.longRun ? s.longRun.distance_m / 1000 : 0;
      return `<div class="card"><div class="spread"><h2 style="margin:0"><span class="swatch" style="background:${color}"></span>${esc(p.display_name)}</h2>
        <span class="sub">${state.links[p.id] ? "Strava ✓" : "No Strava"} · plan ×${factorOf(p.id).toFixed(2)}${(state.settings[p.id] || {}).mds_distance ? ` · MDS ${state.settings[p.id].mds_distance} km` : ""}</span></div>
        <div class="stats" style="margin-top:10px">
          ${started ? `<div class="stat"><span class="sub">Sessions done to date</span><b>${s.done.length} / ${s.due.length}</b>${meter(s.done.length, s.due.length)}</div>
          <div class="stat"><span class="sub">KEY sessions</span><b>${s.keyDone.length} / ${s.keyDue.length}</b>${meter(s.keyDone.length, s.keyDue.length)}</div>
          <div class="stat"><span class="sub">Run km since Dec 7 · actual / plan</span><b>${km1(s.runToDate)} / ${km1(s.planToDate)}</b>${meter(s.runToDate, s.planToDate, s.runToDate > s.planToDate * 1.15)}</div>`
          : `<div class="stat"><span class="sub">Plan starts</span><b>${esc(fmtDay(firstDay, { month: "short", day: "numeric" }))}</b><span class="sub">${s.ss.length} sessions loaded</span></div>`}
          <div class="stat"><span class="sub">Avg run km/week · last 4 wk</span><b>${km1(s.avg4)}</b><span class="sub">Strava + logs</span></div>
        </div>
        <h3 style="margin-top:14px">Weekly running</h3>${weeklyChart(s.weeks, color)}
        <h3 style="margin-top:14px">Long-run ladder</h3>
        <p class="sub">Longest run, last 4 weeks (Strava): <b>${ladder ? km1(ladder) + " km" : "none"}</b>${s.nextLong ? ` · next planned long run ${km1(s.nextLong.km)} km (${esc(fmtDay(s.nextLong.d, { month: "short", day: "numeric" }))})` : ""} · MDS stage 2 is up to 43 km with a full pack.</p>
        ${meter(ladder, 43)}
        <p class="sub">Longest hike or walk since mid-October (Strava): ${s.longHike ? km1(s.longHike.distance_m / 1000) + " km" : "none yet"}. Pack hikes start in Phase 3.</p>
        <h3 style="margin-top:14px">Training mix · last 4 weeks</h3>${mixBar}
        ${s.rpes.length >= 4 ? `<p class="sub">Effort: ${pct(s.rpes.filter((r) => r <= 5).length, s.rpes.length)}% of ${s.rpes.length} logged sessions at RPE ≤ 5 (target ≈ 80% easy; from RPE logs).</p>` : `<p class="sub">Log RPE on Today to see the easy/hard split.</p>`}
        <div class="stats" style="margin-top:10px">
          <div class="stat"><span class="sub">Tests and races done</span><b>${s.tests.length} / ${PLAN.tests.length}</b></div>
          <div class="stat"><span class="sub">Kit ready</span><b>${s.kitOk} / ${s.kitTot}</b>${meter(s.kitOk, s.kitTot)}</div>
        </div></div>`;
    };

    // Season hero: one bar for the whole season, phases in proportion to their length.
    const sA = parseDay(firstDay), sSpan = parseDay(SEASON_END) - sA;
    const xp = (d) => Math.max(0, Math.min(100, ((parseDay(d) - sA) / sSpan) * 100));
    const segs = [...PLAN.phases.map((p) => ({ a: p.a, b: p.b, n: p.n })), { a: mds.d, b: SEASON_END, n: "MDS 120 Peru", race: true }];
    const shade = ["", "mid", "light", "", "mid", "light"];
    const bar = segs.map((g, i) => {
      const len = Math.round((parseDay(g.b) - parseDay(g.a)) / 864e5) + 1;
      const cls = g.race ? "race" : today >= g.a && today <= g.b ? "now" : today > g.b ? "done" : shade[i] || "";
      return `<i class="${cls}" style="flex:${len}" title="${esc(g.n)}: ${esc(fmtDay(g.a))} – ${esc(fmtDay(g.b))}"></i>`;
    }).join("");
    const tx = today < firstDay ? 0 : xp(today);
    const marks = PLAN.races.filter((r) => !r.a && xp(r.d) > 10).map((r) => `<span style="left:${xp(r.d)}%">│<br>${esc(/half/i.test(r.n) ? "Half" : /olympic/i.test(r.n) ? "Olympic" : r.n)}</span>`).join("");
    const phaseLeft = ph ? daysTo(ph.b) + 1 : 0;

    const flagIc = { red: "dot", amber: "warn", info: "info" };
    const flags = shown.flatMap(({ p, s }) => s.flags.map((f) => ({ p, f }))).sort((x, y) => ["red", "amber", "info"].indexOf(x.f[0]) - ["red", "amber", "info"].indexOf(y.f[0]));
    const flagRow = ({ p, f }) => {
      const [first, ...rest] = f[1].split(/(?<=[.:]) /);
      return `<li><a class="attn" href="${f[2]}"><span class="ic ${f[0]}" aria-label="${f[0] === "red" ? "Serious" : f[0] === "amber" ? "Watch" : "Info"}">${svg(flagIc[f[0]], 16)}</span>
        <span style="flex:1"><b>${people.length > 1 ? esc(p.display_name) + " · " : ""}${first.replace(/:$/, "")}</b>${rest.length ? `<span class="sub">${rest.join(" ").replace(/^./, (c) => c.toUpperCase())}</span>` : ""}</span><span class="chev">${svg("chev", 16)}</span></a></li>`;
    };

    const wkCard = ({ p, s }) => {
      const w = s.thisWeek, nx = w.next;
      return `<div class="card"><div style="display:flex;align-items:center;gap:8px;font-weight:700"><span class="swatch" style="background:${personColor(p.id)};margin:0"></span>${esc(p.display_name)}</div>
        <div><div class="mrow"><span>Sessions</span><b>${w.done} / ${w.n}</b></div>${meter(w.done, w.n)}</div>
        <div><div class="mrow"><span>KEY sessions</span><b>${w.keyD} / ${w.keyN}</b></div>${meter(w.keyD, w.keyN)}</div>
        <div><div class="mrow"><span>Run km</span><b>${km1(w.actKm)} / ${km1(w.planKm)}</b></div>${meter(w.actKm, w.planKm, w.actKm > w.planKm * 1.15)}</div>
        <div class="sub" style="font-size:12px;border-top:1px solid var(--line-2);padding-top:10px">Next · <b style="color:var(--text)">${nx ? `${esc(nx.ti)} · ${nx.d === today ? "today" : esc(fmtDay(nx.d, { weekday: "short" }))} ${esc(nx.t)}` : "nothing loaded yet"}</b></div></div>`;
    };

    app.innerHTML = `<div class="pagehead"><div><div class="eyebrow">${esc(fmtDay(today, { weekday: "short", month: "short", day: "numeric" }))}${weekN ? " · Week " + weekN : ""}</div><h1>Season</h1></div></div>
      <section class="seasonhero" aria-label="Season">
        <div class="spread" style="align-items:flex-start">
          <div><div class="big num">${daysTo(mds.d)}</div><div style="font-weight:600;margin-top:6px">days to MDS 120 Peru</div><div class="hm">Ica desert · Nov 27 – Dec 4, 2027</div></div>
          <div style="text-align:right"><div class="hm">Day</div><div class="num" style="font-size:22px;font-weight:600">${dayN}<span class="hm" style="font-size:14px"> / ${totalDays}</span></div></div>
        </div>
        <div class="spread" style="font-size:13px;margin-top:16px"><b>${esc(ph ? ph.n : today < firstDay ? "Pre-season" : "Race")}</b><span class="hm">${ph ? `ends ${esc(fmtDay(ph.b, { month: "short", day: "numeric" }))} · ${phaseLeft} day${phaseLeft === 1 ? "" : "s"} left` : ""}</span></div>
        <div class="todaymark"><span class="${tx < 8 ? "l" : tx > 92 ? "r" : ""}" style="left:${tx}%">▼ Today</span></div>
        <div class="phasebar" style="margin-top:4px" role="img" aria-label="Season phases from ${esc(fmtDay(firstDay))} to Dec 4, 2027">${bar}</div>
        <div class="phasemarks"><span class="l" style="left:0">Start</span>${marks}<span class="r">│<br>MDS</span></div>
      </section>

      ${people.length > 1 ? `<div class="seg full" role="group" aria-label="Show">${[["both", "Both"], ...people.map((p) => [p.id, p.display_name])].map(([id, n]) => `<button data-who="${esc(id)}" class="${ovWho === id ? "on" : ""}" aria-pressed="${ovWho === id}">${esc(n)}</button>`).join("")}</div>` : ""}

      <div class="spread"><h2>Needs attention</h2><span class="sub">${flags.length ? flags.length + " open" : ""}</span></div>
      <div class="card" style="padding:2px 16px"><ul class="list">${flags.length ? flags.map(flagRow).join("")
        : `<li><div class="attn"><span class="ic good">${svg("check", 16)}</span><span style="flex:1"><b>Nothing needs attention</b><span class="sub">Keep stacking easy weeks.</span></span></div></li>`}</ul></div>

      <div class="spread"><h2>This week</h2><a href="#/week" style="font-size:14px;font-weight:600;color:var(--accent);text-decoration:none">Open week</a></div>
      <div class="wk">${shown.map(wkCard).join("")}</div>

      <h2>Coming up</h2>
      <div class="card" style="padding:2px 16px"><ul class="list">${upcoming.map((u) => { const n = daysTo(u.d); return `<li><div class="item" style="justify-content:flex-start;gap:14px"><span class="daybadge ${n <= 7 ? "hot" : ""}"><b>${n}</b><span>${n === 1 ? "day" : "days"}</span></span><span style="flex:1"><div style="font-weight:600">${esc(u.n)}</div><div class="sub">${esc(fmtDay(u.d, { weekday: "short", month: "short", day: "numeric" }))}${u.s ? " · " + esc(u.s) : ""}</div></span></div></li>`; }).join("")}</ul></div>

      ${calibCard(people)}

      <h2>${shown.length > 1 ? "Each of us" : "Details"}</h2>
      ${shown.map(personCard).join("")}
      <p class="sub center">Actual numbers come from Strava and your logs; plan numbers from plan.js scaled by each volume factor. Effort split is an estimate from RPE.</p>`;
    app.querySelectorAll("[data-who]").forEach((b) => (b.onclick = () => { ovWho = b.dataset.who; viewOverview(); }));
  }

  // ---------- start ----------
  // Same start-up pattern as Strength Tracker.
  let booted = false;
  sb.auth.onAuthStateChange(async (event, session) => {
    if (event === "PASSWORD_RECOVERY") state.recovery = true;
    const newUser = session ? session.user : null;
    const changed = (newUser && newUser.id) !== (state.user && state.user.id);
    state.user = newUser;
    if (event === "TOKEN_REFRESHED" || (booted && !changed && event !== "PASSWORD_RECOVERY")) return;
    booted = true;
    // Defer so we don't call Supabase from inside its own auth callback.
    setTimeout(async () => {
      if (state.user) {
        try {
          await loadShared();
          const name = ((state.user.user_metadata || {}).display_name || "").trim();
          if (!state.me && name) {
            const { error } = await sb.from("profiles").upsert({ id: state.user.id, display_name: name.slice(0, 40) });
            if (!error) await loadShared();
          }
        } catch (e) { fail(e, "load"); }
      } else { state.me = null; state.profiles = []; state.settings = {}; state.links = {}; }
      route();
      if (state.user) maybeAutoCalibrate();
    }, 0);
  });
})();
