/* Calibration engine for MDS 2027 Training. Pure functions, no database calls.
   Everything is worked out from Strava activities, test results, session logs and any heart-rate values
   the person typed in on Me. Every number carries its source so the app can label it.

   Methods (sources in README):
   - 80/20 Endurance (Matt Fitzgerald): 7 zones (1, 2, X, 3, Y, 4, 5). Run HR as % of LTHR, run pace as % of
     threshold speed, bike as % of FTP. About 80% of time in zones 1-2; X and Y are gray zones to avoid.
     Threshold pace = pace you can hold for about an hour (the 20-min test gives it directly).
   - Norwegian method, "singles" version for non-elite athletes: 2-3 sub-threshold interval sessions a week,
     about 80-87% of max HR, everything else easy (under about 70% of max HR; long run 70-75%).
     Short reps at ~15K pace, medium at half-marathon pace, long at ~30K to marathon pace.
*/
(function () {
  "use strict";

  const RIEGEL = 1.06;
  const ZONES_8020 = {
    hr: [["1", 0.72, 0.81], ["2", 0.81, 0.90], ["X", 0.90, 0.95], ["3", 0.95, 1.00], ["Y", 1.00, 1.02], ["4", 1.02, 1.05], ["5", 1.05, null]],
    pace: [["1", 0.60, 0.76], ["2", 0.76, 0.87], ["X", 0.87, 0.93], ["3", 0.93, 1.00], ["Y", 1.00, 1.02], ["4", 1.02, 1.15], ["5", 1.15, null]],
    bike: [["1", 0.50, 0.70], ["2", 0.70, 0.83], ["X", 0.83, 0.91], ["3", 0.91, 1.00], ["Y", 1.00, 1.02], ["4", 1.02, 1.10], ["5", 1.10, null]],
  };
  // Reference values for "race-ready" on MDS. Long run = the longest stage (up to 43 km with a full pack).
  // Weekly 55 km is the Phase 2 peak in the season plan; it is scaled by each person's volume factor.
  const READY = { longKm: 43, weeklyKm: 55, easyShare: 0.8, consistency: 0.85 };

  const pad = (n) => String(n).padStart(2, "0");
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return iso(d); };
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const cat = (t) => {
    t = t || "";
    if (/Run/.test(t)) return "Run";
    if (/Ride/.test(t)) return "Bike";
    if (/Swim/.test(t)) return "Swim";
    if (/WeightTraining|Workout|Crossfit/.test(t)) return "Strength";
    if (/Walk|Hike/.test(t)) return "Hike";
    return "Other";
  };
  // "1:42:10", "48:30" or "48:30.5" -> seconds
  function parseTime(t) {
    const m = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.\d+)?\s*$/.exec(String(t || ""));
    return m ? (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3] : null;
  }
  // Speed (m/s) you could hold for 60 minutes, from a performance of `meters` in `sec` (Riegel).
  const v60From = (meters, sec) => (meters / sec) * Math.pow(sec / 3600, 1 - 1 / RIEGEL);
  // Race pace (s/km) for a distance, from the 60-minute speed.
  const racePace = (v60, km) => { const d60 = v60 * 3600; const t = 3600 * Math.pow((km * 1000) / d60, RIEGEL); return t / km; };
  const paceOf = (v) => 1000 / v;

  function compute(o) {
    const asOf = o.asOf;
    const acts = (o.acts || []).filter((a) => a.start_local && a.start_local.slice(0, 10) <= asOf);
    const inWin = (days) => { const from = addDays(asOf, -days + 1); return acts.filter((a) => a.start_local.slice(0, 10) >= from); };
    const st = o.settings || {};
    const tests = Object.fromEntries((o.tests || []).filter((t) => t.result && (!t.done_on || t.done_on <= asOf)).map((t) => [t.test_id, t]));
    const runs = (list) => list.filter((a) => cat(a.sport_type) === "Run" && a.distance_m > 0 && a.moving_s > 0);
    const isTrail = (a) => /Trail/.test(a.sport_type || "") || (a.elev_gain_m || 0) / Math.max(1, a.distance_m / 1000) > 15;
    const a112 = inWin(112), a56 = inWin(56), a28 = inWin(28), a365 = inWin(365);

    // ---- max HR ----
    let hrMax = null;
    if (st.max_hr) hrMax = { v: st.max_hr, src: "entered on Me" };
    else {
      const seen = Math.max(0, ...a365.map((a) => Number(a.max_hr) || 0));
      if (seen >= 140) hrMax = { v: Math.round(seen), src: "highest seen in Strava, 12 months (true max may be higher)" };
    }

    // ---- threshold pace (run) ----
    let thr = null;
    const fromTest = (id, km, label) => {
      const t = tests[id]; if (!t) return null;
      const sec = parseTime(t.result); if (!sec) return null;
      return { v: v60From(km * 1000, sec), src: `${label} on ${t.done_on || "recent date"}` };
    };
    thr = fromTest("run10", 10, "10 km test") || fromTest("half", 21.0975, "Ottawa half");
    const bestV60 = (list) => runs(list).filter((a) => a.distance_m >= 4000 && a.moving_s >= 900 && a.moving_s <= 4 * 3600 && !isTrail(a))
      .reduce((b, a) => { const v = v60From(Number(a.distance_m), a.moving_s); return !b || v > b.v ? { v, a } : b; }, null);
    const recentBest = bestV60(a56) || bestV60(a112);
    const winLabel = bestV60(a56) ? "8 weeks" : "16 weeks";
    const riegelThr = recentBest && { v: recentBest.v, src: `best Strava run in ${winLabel} (${(recentBest.a.distance_m / 1000).toFixed(1)} km on ${recentBest.a.start_local.slice(0, 10)}; whole-run average, so likely conservative)` };
    // 12-month best threshold: from earlier monthly calibrations when the app passes them (same method), else best run.
    const riegelPeak = bestV60(a365);
    let peak = o.peakV ? { v: o.peakV } : riegelPeak;

    // ---- LTHR ----
    let lthr = null;
    if (st.lthr) lthr = { v: st.lthr, src: "entered on Me" };
    else {
      const cands = runs(a112).filter((a) => a.avg_hr && a.moving_s >= 1200 && a.moving_s <= 4500).map((a) => Number(a.avg_hr));
      const top = cands.length ? Math.max(...cands) : null;
      if (hrMax && top) lthr = { v: Math.round(clamp(top, 0.85 * hrMax.v, 0.92 * hrMax.v)), src: "hardest 20-75 min Strava run, kept within 85-92% of max HR (estimate)" };
      else if (top) lthr = { v: Math.round(top), src: "hardest 20-75 min Strava run (estimate; a 20-min test is better)" };
      else if (hrMax) lthr = { v: Math.round(0.89 * hrMax.v), src: "89% of max HR (rough estimate)" };
    }
    if (!hrMax && lthr) hrMax = { v: Math.round(lthr.v / 0.89), src: "LTHR ÷ 0.89 (rough estimate)" };

    // Heart-rate method: on each flat run with HR, scale its speed up to threshold HR using heart-rate reserve
    // (speed rises roughly in line with HR above resting). The median of those estimates is more robust than
    // one best run, because most runs are not all-out. Preferred over whole-run Riegel when there are 4+ runs.
    const rest = Number(st.resting_hr) || 55;
    if (!thr && lthr) {
      const est = runs(a56).filter((a) => a.avg_hr && a.distance_m >= 4000 && !isTrail(a) && a.avg_hr >= 0.75 * lthr.v && a.avg_hr <= 1.02 * lthr.v)
        .map((a) => (a.distance_m / a.moving_s) * ((lthr.v - rest) / (a.avg_hr - rest)));
      if (est.length >= 4) {
        const v = median(est);
        thr = { v, src: `heart-rate method: ${est.length} Strava runs in 8 weeks scaled to LTHR ${lthr.v} (resting HR ${st.resting_hr ? st.resting_hr : "55 assumed"}; estimate)` };
        if (riegelThr && riegelThr.v > v) thr = riegelThr; // a real hard effort beats the model
      }
    }
    if (!thr && riegelThr) thr = riegelThr;

    // ---- bike FTP, swim ----
    let ftp = null;
    if (tests.bike20 && Number(tests.bike20.result) > 0) ftp = { v: Math.round(Number(tests.bike20.result) * 0.95), src: `20-min test on ${tests.bike20.done_on || "recent date"} × 0.95` };
    else {
      const rides = inWin(112).filter((a) => cat(a.sport_type) === "Bike" && (a.weighted_watts || a.avg_watts) && a.moving_s >= 1200);
      const best = rides.reduce((b, a) => { const w = Number(a.weighted_watts || a.avg_watts) * (a.moving_s < 2400 ? 0.95 : 1); return w > b ? w : b; }, 0);
      if (best) ftp = { v: Math.round(best), src: "best Strava ride power in 16 weeks (whole-ride, conservative)" };
      else if (o.legacyFtp) ftp = { v: o.legacyFtp, src: "old benchmark (stale)" };
    }
    let swim = null;
    const s400 = tests.swim400 && parseTime(tests.swim400.result);
    if (s400) swim = { v: s400 / 4, src: `400 m test on ${tests.swim400.done_on || "recent date"}` };
    else {
      const sw = inWin(112).filter((a) => cat(a.sport_type) === "Swim" && a.distance_m >= 400 && a.moving_s > 0);
      const best = sw.reduce((b, a) => Math.min(b, a.moving_s / (a.distance_m / 100)), Infinity);
      if (isFinite(best)) swim = { v: best, src: "best Strava swim in 16 weeks (whole-swim average)" };
    }

    if (thr && (!peak || thr.v > peak.v)) peak = { v: thr.v };

    // ---- zones ----
    const zones = { run: null, hr: null, bike: null, norw: null };
    if (thr) zones.run = ZONES_8020.pace.map(([z, lo, hi]) => ({ z, slow: Math.round(paceOf(thr.v * lo)), fast: hi ? Math.round(paceOf(thr.v * hi)) : null }));
    if (lthr) zones.hr = ZONES_8020.hr.map(([z, lo, hi]) => ({ z, lo: Math.round(lthr.v * lo), hi: hi ? Math.round(lthr.v * hi) : null }));
    if (ftp) zones.bike = ZONES_8020.bike.map(([z, lo, hi]) => ({ z, lo: Math.round(ftp.v * lo), hi: hi ? Math.round(ftp.v * hi) : null }));
    if (hrMax || thr) {
      zones.norw = {
        // 80-87% of max HR, but never above ~97% of LTHR: it must stay sub-threshold whichever estimate is off.
        subT: hrMax ? (() => { const hi = Math.round(Math.min(hrMax.v * 0.87, lthr ? lthr.v * 0.97 : Infinity)); return [Math.min(Math.round(hrMax.v * 0.80), hi - 8), hi]; })() : null,
        easyCap: hrMax ? Math.round(hrMax.v * 0.70) : null,
        longRun: hrMax ? [Math.round(hrMax.v * 0.70), Math.round(hrMax.v * 0.75)] : null,
        short: thr ? Math.round(racePace(thr.v, 15)) : null,
        medium: thr ? Math.round(racePace(thr.v, 21.0975)) : null,
        long: thr ? [Math.round(racePace(thr.v, 30)), Math.round(racePace(thr.v, 42.195))] : null,
      };
      // Where the sub-threshold band sits in 80/20 terms (helps keep both systems honest).
      if (zones.norw.subT && lthr) zones.norw.subTasLTHR = [Math.round((zones.norw.subT[0] / lthr.v) * 100), Math.round((zones.norw.subT[1] / lthr.v) * 100)];
    }

    // ---- volume, endurance, consistency ----
    const km = (list, cats) => list.filter((a) => cats.includes(cat(a.sport_type))).reduce((t, a) => t + (Number(a.distance_m) || 0) / 1000, 0);
    const hours = (list) => list.filter((a) => cat(a.sport_type) !== "Other" || a.moving_s).reduce((t, a) => t + (a.moving_s || 0) / 3600, 0);
    const longest = (list, cats) => list.filter((a) => cats.includes(cat(a.sport_type))).reduce((m, a) => Math.max(m, (Number(a.distance_m) || 0) / 1000), 0);
    const tof = (list) => list.filter((a) => ["Run", "Hike"].includes(cat(a.sport_type))).reduce((m, a) => Math.max(m, (a.moving_s || 0) / 60), 0);
    let activeWeeks = 0;
    for (let w = 0; w < 8; w++) {
      const to = addDays(asOf, -7 * w), from = addDays(to, -6);
      if (acts.filter((a) => { const d = a.start_local.slice(0, 10); return d >= from && d <= to; }).length >= 3) activeWeeks++;
    }
    const vol = {
      runKm4: km(a28, ["Run"]) / 4, runKm8: km(a56, ["Run"]) / 8, footKm4: km(a28, ["Run", "Hike"]) / 4,
      hours4: hours(a28) / 4, longRun8: longest(a56, ["Run"]), longFoot8: longest(a56, ["Run", "Hike"]), longRun12m: longest(a365, ["Run"]),
      timeOnFeet8: tof(a56), elevWk4: a28.reduce((t, a) => t + (Number(a.elev_gain_m) || 0), 0) / 4, consistency: activeWeeks / 8,
      runs8: runs(a56).length,
    };

    // ---- intensity distribution, last 4 weeks, by time ----
    let lo = 0, mid = 0, hi = 0, method = null;
    const endurance = a28.filter((a) => ["Run", "Bike", "Swim", "Hike"].includes(cat(a.sport_type)) && a.moving_s);
    for (const a of endurance) {
      const t = a.moving_s / 60; let r = null;
      if (lthr && a.avg_hr) { r = a.avg_hr / lthr.v; method = method || "heart rate"; if (r < 0.90) lo += t; else if (r < 1.0) mid += t; else hi += t; continue; }
      if (thr && cat(a.sport_type) === "Run" && a.distance_m) { r = (a.distance_m / a.moving_s) / thr.v; method = method || "pace"; if (r < 0.87) lo += t; else if (r < 1.0) mid += t; else hi += t; continue; }
      if (cat(a.sport_type) === "Hike") lo += t;
    }
    const tot = lo + mid + hi;
    const intensity = tot ? { low: lo / tot, mid: mid / tot, high: hi / tot, minutes: Math.round(tot), method: method || "activity type" } : null;
    const rpes = (o.logs || []).filter((l) => l.rpe && l.updated_at && l.updated_at.slice(0, 10) > addDays(asOf, -28) && l.updated_at.slice(0, 10) <= asOf).map((l) => l.rpe);
    const rpeEasy = rpes.length >= 4 ? rpes.filter((r) => r <= 4).length / rpes.length : null;

    // ---- aerobic efficiency: metres per heartbeat on easy, flat runs ----
    const easyRuns = runs(a56).filter((a) => a.avg_hr && a.distance_m >= 4000 && !isTrail(a) && (!lthr || a.avg_hr < 0.9 * lthr.v));
    const eff = easyRuns.length >= 2 ? { v: median(easyRuns.map((a) => (a.distance_m / a.moving_s) * 60 / a.avg_hr)), n: easyRuns.length } : null;

    // ---- plan adherence (if the plan has started) ----
    const due = (o.sessions || []).filter((s) => s.d < asOf && s.d >= addDays(asOf, -28));
    const doneIds = new Set((o.doneIds || []));
    const adherence = due.length ? { done: due.filter((s) => doneIds.has(s.id)).length, due: due.length, keyDone: due.filter((s) => s.tag === "KEY" && doneIds.has(s.id)).length, keyDue: due.filter((s) => s.tag === "KEY").length } : null;

    // ---- readiness for MDS (0-100) ----
    const f = Number(st.volume_factor || 1);
    const easyShare = intensity ? intensity.low : rpeEasy;
    const parts = [
      { k: "endurance", label: "Longest run/hike, 8 wk, vs 43 km stage", v: vol.longFoot8, target: READY.longKm, w: 30, unit: "km" },
      { k: "volume", label: "Run + hike km/week, 4 wk, vs peak", v: vol.footKm4, target: READY.weeklyKm * f, w: 25, unit: "km/wk" },
      { k: "consistency", label: "Weeks with 3+ sessions, last 8", v: vol.consistency, target: READY.consistency, w: 15, unit: "share" },
      { k: "engine", label: "Threshold pace vs your 12-month best", v: thr && peak ? thr.v / peak.v : null, target: 1, w: 20, unit: "ratio" },
      { k: "discipline", label: "Easy share of training time", v: easyShare, target: READY.easyShare, w: 10, unit: "share" },
    ];
    const scored = parts.filter((p) => p.v != null);
    const wsum = scored.reduce((t, p) => t + p.w, 0);
    const score = wsum ? Math.round((scored.reduce((t, p) => t + p.w * clamp(p.v / p.target, 0, 1), 0) / wsum) * 100) : null;

    // ---- suggestions for plan settings ----
    const rawF = Math.round(((vol.runKm8 + 5) / 25) * 20) / 20;
    const cur = Number(st.volume_factor || 1);
    const sugF = st.volume_factor ? clamp(rawF, cur - 0.10, cur + 0.10) : rawF; // ramp gradually: at most ±0.10 a month
    const suggest = {
      volume_factor: Math.round(clamp(sugF, 0.4, 1.2) * 100) / 100,
      easy_pace_s: thr ? Math.round(paceOf(thr.v * 0.80)) : null,       // middle of 80/20 zone 2
      threshold_pace_s: thr ? Math.round(paceOf(thr.v)) : null,
    };

    return {
      asOf, v: 1, hrMax, lthr, thr: thr ? { v: thr.v, pace: Math.round(paceOf(thr.v)), src: thr.src } : null,
      peakPace: peak ? Math.round(paceOf(peak.v)) : null, ftp, swim, zones, vol, intensity, rpeEasy, rpeN: rpes.length, eff, adherence,
      readiness: { score, parts }, suggest,
      inputs: { activities: acts.length, runs16: runs(a112).length, withHr: runs(a112).filter((a) => a.avg_hr).length, tests: Object.keys(tests) },
    };
  }

  // Which 80/20 zone a running speed (m/s) falls in for this calibration.
  function zoneOfSpeed(c, v) {
    if (!c.thr) return null;
    const r = v / c.thr.v;
    if (r < 0.60) return "below 1";
    const z = ZONES_8020.pace.find(([, lo, hi]) => r >= lo && (hi == null || r < hi));
    return z ? z[0] : null;
  }

  // How far apart two people are, for training and racing together.
  function gap(a, b) {
    if (!a || !b || !a.thr || !b.thr) return null;
    const [fast, slow] = a.thr.v >= b.thr.v ? [a, b] : [b, a];
    const speedGap = 1 - slow.thr.v / fast.thr.v;                 // 0.12 = slower is 12% slower at threshold
    const endF = Math.max(fast.vol.longFoot8, 1), endS = slow.vol.longFoot8;
    const endGap = clamp(1 - endS / endF, 0, 1);
    const volGap = fast.vol.footKm4 ? clamp(1 - slow.vol.footKm4 / fast.vol.footKm4, 0, 1) : 0;
    const index = Math.round((speedGap * 0.5 + endGap * 0.3 + volGap * 0.2) * 100); // speed weighs most: it sets the shared pace
    // Shared pace = the slower person's zone 2 (80/20). Where does it sit for the faster one?
    const togetherV = slow.thr.v * 0.80;
    return {
      fastIsA: fast === a, speedGapPct: Math.round(speedGap * 100), thrGapS: slow.thr.pace - fast.thr.pace,
      endGapPct: Math.round(endGap * 100), volGapPct: Math.round(volGap * 100), index,
      level: index <= 8 ? "close" : index <= 15 ? "manageable" : "wide",
      togetherPace: Math.round(paceOf(togetherV)), fastZoneAtTogether: zoneOfSpeed(fast, togetherV),
    };
  }

  window.CALIB = { compute, gap, zoneOfSpeed, parseTime, racePace, ZONES_8020, READY, cat };
})();
