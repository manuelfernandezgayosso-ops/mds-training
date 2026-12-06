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
  function sessionsFor(uid) {
    const f = factorOf(uid);
    const st = state.settings[uid] || {};
    const easy = st.easy_pace_s ? `about ${mmss(st.easy_pace_s)}/km` : "at your easy pace";
    return PLAN.sessions.map((s) => {
      let ti = s.ti, x = s.x.replace("about 6:20-6:45/km for now", easy);
      let km = s.km;
      if (f !== 1) {
        const sc = (str) => str.replace(/(\d+(?:\.\d+)?) km/g, (_, n) => `${roundKm(Number(n) * f)} km`);
        ti = sc(ti); x = sc(x);
        x = x.replace(/ \(old best: 246 W, 2018\)/, "").replace(/ Last benchmark: 3:39\/100 m\./, "");
        km = km ? roundKm(km * f) : 0;
      }
      return { ...s, ti, x, km };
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
    const hash = location.hash.replace(/^#\/?/, "");
    const [path, query] = hash.split("?");
    const params = new URLSearchParams(query || "");
    const part = path.split("/").filter(Boolean)[0] || "";
    const nav = { "": "today", week: "week", overview: "overview", activity: "activity", races: "races", kit: "kit", me: "me" }[part] || "today";
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === nav));
    const views = { "": () => viewToday(params.get("d")), week: viewWeek, overview: viewOverview, activity: viewActivity, races: viewRaces, kit: viewKit, me: () => viewMe(params.get("strava")) };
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
      const stLabel = { done: "Done", swapped: "Swapped", skipped: "Skipped", auto: m && m.lifts ? "Logged in Strength" : "Synced from Strava" }[st] || "";
      const strava = m && !m.lifts ? `<div class="note">From Strava: <b>${esc(m.name || m.sport_type)}</b> · ${m.distance_m ? km1(m.distance_m / 1000) + " km · " : ""}${m.moving_s ? Math.round(m.moving_s / 60) + " min" : ""}${m.avg_hr ? " · " + Math.round(m.avg_hr) + " bpm" : ""}
        ${log.km == null ? `<br><button class="secondary" data-use="${s.id}" style="margin-top:8px">Use these numbers</button>` : ""}</div>` : "";
      const lift = s.sp === "Strength" ? `<p><a class="btn secondary" href="${esc(cfg.STRENGTH_URL || "#")}">Open Strength Tracker</a> ${m && m.lifts ? `<span class="sub">Lifts logged today ✓</span>` : ""}</p>` : "";
      return `<div class="card ${s.tag === "KEY" ? "key" : ""} ${first ? "hero" : ""}">${first ? DUNES : ""}
        <div class="sub">${esc(fmtDay(s.d, { weekday: "long", month: "long", day: "numeric" }))} · ${esc(s.t)} · Week ${s.w}</div>
        <h2 class="${first ? "title-xl" : ""}" style="margin:4px 0">${esc(s.ti)}</h2>
        <div class="chips"><span class="chip ${s.tag === "KEY" ? "key" : ""}">${s.tag}</span><span class="chip">${esc(s.sp)}</span>${s.km ? `<span class="chip">${km1(s.km)} km</span>` : ""}<span class="chip">${s.min} min</span>${stLabel ? `<span class="chip ok">${esc(stLabel)}</span>` : ""}</div>
        <p>${esc(s.x)}</p>${strava}${lift}
        <form data-log="${s.id}">
          <div class="grid3">
            <div><label for="km-${s.id}">Actual km</label><input id="km-${s.id}" name="km" inputmode="decimal" value="${esc(log.km ?? "")}"></div>
            <div><label for="mn-${s.id}">Minutes</label><input id="mn-${s.id}" name="minutes" inputmode="numeric" value="${esc(log.minutes ?? "")}"></div>
            <div><label for="rp-${s.id}">RPE 1–10</label><input id="rp-${s.id}" name="rpe" inputmode="numeric" value="${esc(log.rpe ?? "")}"></div>
          </div>
          <label for="nt-${s.id}">Notes</label><input id="nt-${s.id}" name="note" maxlength="300" value="${esc(log.note ?? "")}" placeholder="Legs, sleep, niggles…">
          <div class="row" style="margin-top:10px">
            <button class="sea" name="st" value="done">✓ Done</button><button class="secondary" name="st" value="swapped">Swapped</button>
            <button class="secondary" name="st" value="skipped">Skipped</button>${log.status ? `<button class="secondary" name="st" value="">Clear</button>` : ""}
          </div>
        </form></div>`;
    };

    const counts = PLAN.races.filter((r) => daysTo(r.d) >= 0).map((r) => `<div class="${r.a ? "a" : ""}"><b>${daysTo(r.d)}</b><span class="small">days to ${esc(r.n)}${r.est ? " (est.)" : ""}</span></div>`).join("");
    app.innerHTML = `
      <div class="spread"><div class="row"><button class="secondary" id="prev" aria-label="Previous day">‹</button><button class="secondary" id="now">Today</button><button class="secondary" id="next" aria-label="Next day">›</button></div>
      <span class="sub">${esc((day === todayStr() ? "Today · " : "") + fmtDay(day))}${ph ? " · " + esc(ph.n) : ""}</span></div>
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
      try { await saveLog(id, patch); toast(patch.status ? "Saved: " + patch.status : "Saved"); viewToday(); } catch (e) { fail(e, "log"); }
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
    const head = `<div class="spread"><h1>Week of ${esc(fmtDay(weekStart, { month: "short", day: "numeric" }))}</h1>
      <div class="seg"><button data-mode="me" class="${weekMode === "me" ? "on" : ""}">Me</button><button data-mode="group" class="${weekMode === "group" ? "on" : ""}">Group</button></div></div>
      <div class="row" style="margin:6px 0 10px"><button class="secondary" id="wp">‹ Prev</button><button class="secondary" id="wn">This week</button><button class="secondary" id="wx">Next ›</button></div>`;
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
    app.innerHTML = `<h1>Races and tests</h1>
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
    app.innerHTML = `<div class="spread"><h1>Pack and kit</h1><b>${ok} / ${tot} ready</b></div>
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
    app.innerHTML = `<h1>${esc(state.me.display_name)}</h1>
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
          </div>
          <p class="err" id="seterr"></p><div class="row"><button>Save plan settings</button>${link ? `<button type="button" class="secondary" id="calb">Suggest from my Strava</button>` : ""}</div>
        </form></div>
      <div class="card"><h2 style="margin-top:0">Strength</h2><p>Lifts logged in Strength Tracker count toward your strength sessions here automatically.</p>
        <a class="btn secondary" href="${esc(cfg.STRENGTH_URL || "#")}">Open Strength Tracker</a></div>
      <p class="center"><button class="link" id="out">Sign out</button></p>`;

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
      const row = { user_id: state.user.id, volume_factor: Math.round(vf * 100) / 100, easy_pace_s: ep, threshold_pace_s: tp,
        mds_distance: f.md.value ? Number(f.md.value) : null, calibrated_at: $("#cal").innerHTML ? new Date().toISOString() : st.calibrated_at || null, updated_at: new Date().toISOString() };
      const { error } = await sb.from("training_settings").upsert(row, { onConflict: "user_id" });
      if (error) { $("#seterr").textContent = error.message; return; }
      await loadShared(); toast("Plan settings saved");
    };
    $("#out").onclick = async () => { await sb.auth.signOut(); };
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

    return { uid, ss, due, done, keyDue, keyDone, weeks, runToDate, planToDate, avg4, longRun, longHike, nextLong, mix, mixTotal, rpes, tests, kitTot, kitOk, flags };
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
    ].filter((x) => x.d >= today).sort((x, y) => (x.d < y.d ? -1 : 1)).slice(0, 6);

    const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
    const meter = (a, b, over) => `<div class="bar"><i class="${over ? "over" : ""}" style="width:${b ? Math.min(100, (a / b) * 100) : 0}%"></i></div>`;
    const flagIcon = { red: "●", amber: "▲", info: "i" };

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

    const allFlags = pics.flatMap(({ p, s }) => s.flags.map((f) => ({ p, f }))).sort((x, y) => ["red", "amber", "info"].indexOf(x.f[0]) - ["red", "amber", "info"].indexOf(y.f[0]));

    app.innerHTML = `<div class="spread"><h1>Big picture</h1><span class="sub">${esc(fmtDay(today, { weekday: "short", month: "short", day: "numeric" }))}</span></div>
      <div class="card hero">${DUNES}
        <div class="stats">
          <div class="stat"><span class="sub">Days to MDS Peru</span><b style="color:var(--accent)">${daysTo(mds.d)}</b></div>
          <div class="stat"><span class="sub">Season progress</span><b>${today < firstDay ? "Starts tomorrow" : `Week ${weekN}`}</b>${meter(dayN, totalDays)}<span class="sub">day ${dayN} of ${totalDays}</span></div>
          <div class="stat"><span class="sub">Current phase</span><b style="font-size:18px">${esc(ph ? ph.n : today < firstDay ? "Pre-season" : "Race")}</b>${ph ? `<span class="sub">ends ${esc(fmtDay(ph.b, { month: "short", day: "numeric" }))}</span>` : ""}</div>
        </div>
        <div style="margin-top:12px">${seasonTimeline(today)}</div>
        <p class="sub">Phases shaded orange, MDS week in teal, races as ticks. Hover or tap a segment for dates.</p>
      </div>

      <h2>Gaps and flags</h2>
      <div class="card" style="padding:2px 14px"><ul class="list">${allFlags.length ? allFlags.map(({ p, f }) => `<li><a href="${f[2]}"><span class="flag ${f[0]}" aria-label="${f[0] === "red" ? "Serious" : f[0] === "amber" ? "Watch" : "Info"}">${flagIcon[f[0]]}</span><span style="flex:1"><b>${esc(p.display_name)}</b> · ${f[1]}</span><span class="sub">›</span></a></li>`).join("")
        : `<li><div class="item"><span class="flag good">✓</span><span style="flex:1">No gaps right now. Keep stacking easy weeks.</span></div></li>`}</ul></div>

      <h2>Coming up</h2>
      <div class="card" style="padding:2px 14px"><ul class="list">${upcoming.map((u) => `<li><div class="item"><span><div>${esc(u.n)}</div><div class="sub">${esc(fmtDay(u.d, { weekday: "short", month: "short", day: "numeric", year: "numeric" }))}${u.s ? " · " + esc(u.s) : ""}</div></span><b>${daysTo(u.d)} d</b></div></li>`).join("")}</ul></div>

      ${people.length > 1 ? `<h2>Side by side</h2>
      <div class="card" style="overflow-x:auto"><table class="cmp"><thead><tr><th></th>${pics.map(({ p }) => `<th><span class="swatch" style="background:${personColor(p.id)}"></span>${esc(p.display_name)}</th>`).join("")}</tr></thead><tbody>
        <tr><th>Sessions done</th>${pics.map(({ s }) => `<td>${s.due.length ? pct(s.done.length, s.due.length) + "%" : "–"}</td>`).join("")}</tr>
        <tr><th>KEY done</th>${pics.map(({ s }) => `<td>${s.keyDue.length ? pct(s.keyDone.length, s.keyDue.length) + "%" : "–"}</td>`).join("")}</tr>
        <tr><th>Run km/wk (4 wk)</th>${pics.map(({ s }) => `<td>${km1(s.avg4)}</td>`).join("")}</tr>
        <tr><th>Longest run (4 wk)</th>${pics.map(({ s }) => `<td>${s.longRun ? km1(s.longRun.distance_m / 1000) + " km" : "–"}</td>`).join("")}</tr>
        <tr><th>Hours trained (4 wk)</th>${pics.map(({ s }) => `<td>${km1(s.mixTotal)} h</td>`).join("")}</tr>
        <tr><th>Tests done</th>${pics.map(({ s }) => `<td>${s.tests.length} / ${PLAN.tests.length}</td>`).join("")}</tr>
        <tr><th>Kit ready</th>${pics.map(({ s }) => `<td>${s.kitOk} / ${s.kitTot}</td>`).join("")}</tr>
        <tr><th>Open flags</th>${pics.map(({ s }) => `<td>${s.flags.length}</td>`).join("")}</tr>
      </tbody></table><p class="sub">Each person's plan is scaled to their own volume, so compare percentages, not raw km.</p></div>` : ""}

      <h2>Each of us</h2>
      ${pics.map(personCard).join("")}
      <p class="sub center">Actual numbers come from Strava and your logs; plan numbers from plan.js scaled by each volume factor. Effort split is an estimate from RPE.</p>`;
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
    }, 0);
  });
})();
