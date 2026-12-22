/* Double-progression coach: JS port of engine.py + readiness.py.
 * Pure functions, no network. Works in a browser (window.Coach) and in node (module.exports).
 * Sessions: [{date:"YYYY-MM-DD", title:"CT", lifts:{exercise:[[lb,reps],...]}}]
 */
(function (root) {
  "use strict";

  function makeCoach(cfg) {
    const jumpFor = cfg.jumpFor || ((ex) => (ex in cfg.jumps ? cfg.jumps[ex] : ex.includes("Machine") ? 10 : 5));
    const musclesFor = cfg.musclesFor || ((ex) => cfg.muscles[ex] || [[], []]);
    const rangeFor = cfg.rangeFor || ((track, ex) => cfg.ranges[track + "|" + ex] || cfg.defaultRange);
    const maxBy = (arr, key) => arr.reduce((best, x) => {
      if (best === null) return x;
      const a = key(x), b = key(best);
      for (let i = 0; i < a.length; i++) { if (a[i] > b[i]) return x; if (a[i] < b[i]) return best; }
      return best;
    }, null);

    // Lighter sets before the first top-weight set are warm-up/ramp sets when they are
    // <=95% of the top weight and there are no more of them than top-weight sets.
    function splitWarmups(sets) {
      const top = Math.max(...sets.map((s) => s[0]));
      const topFirst = sets.findIndex((s) => s[0] === top);
      const nTop = sets.filter((s) => s[0] === top).length;
      let ramp = [];
      sets.forEach((s, i) => { if (i < topFirst && s[0] <= 0.95 * top) ramp.push(i); });
      if (ramp.length > nTop) ramp = [];
      return {
        work: sets.filter((_, i) => !ramp.includes(i)),
        warm: sets.filter((_, i) => ramp.includes(i)),
      };
    }

    // group working sets by weight, heaviest first
    function groups(work) {
      const m = new Map();
      work.forEach(([w, r]) => { if (!m.has(w)) m.set(w, []); m.get(w).push(r); });
      return [...m.entries()].sort((a, b) => b[0] - a[0]);
    }

    function recommendGroup(ex, weight, reps, lo, hi) {
      const n = reps.length, jump = jumpFor(ex);
      if (reps.every((r) => r >= hi)) {
        return { action: "add_weight", weight: weight + jump, target: Array(n).fill(lo),
          why: `every set hit ${hi}+, add ${jump} lb and restart at ${lo}` };
      }
      const below = reps.filter((r) => r <= lo - 3).length;
      if (n >= 2 && below * 2 > n) {
        return { action: "reduce_weight", weight: weight - jump, target: Array(n).fill(lo),
          why: `most sets landed 3+ reps under ${lo}, drop ${jump} lb and rebuild` };
      }
      return { action: "add_reps", weight, target: reps.map((r) => Math.min(hi, r + 1)),
        why: `hold ${weight} lb, add a rep where you can (cap ${hi})` };
    }

    // Has this lift slipped since last time, or gone nowhere for three sessions?
    // Judged on working sets and the reps done at the heaviest weight.
    function progress(hist, ex) {
      const unit = cfg.unit || "lb";
      const seen = hist.filter((s) => ex in s.lifts).slice(-3).map((s) => {
        const work = splitWarmups(s.lifts[ex]).work, top = Math.max(...work.map((x) => x[0]));
        return { top, sets: work.length, reps: work.filter((x) => x[0] === top).reduce((a, x) => a + x[1], 0) };
      });
      if (seen.length < 2) return null;
      const now = seen[seen.length - 1], prev = seen[seen.length - 2];
      const down = (text) => ({ kind: "down", text });
      if (now.top < prev.top) return down(`Weight down: ${prev.top} to ${now.top} ${unit}`);
      if (now.sets < prev.sets) return down(`Fewer sets: ${prev.sets} to ${now.sets}`);
      // one rep either way is normal day-to-day noise
      if (now.top === prev.top && now.sets === prev.sets && prev.reps - now.reps >= 2) {
        return down(`Reps down: ${prev.reps} to ${now.reps} at ${now.top} ${unit}`);
      }
      const first = seen[0];
      if (seen.length === 3 && seen.every((x) => x.top === first.top && x.sets <= first.sets && x.reps <= first.reps)) {
        return { kind: "stalled", text: `Stalled: no gain in 3 sessions at ${now.top} ${unit}` };
      }
      return null;
    }

    function nextTargets(sessions, track) {
      const hist = sessions.filter((s) => s.title === track);
      if (!hist.length) return [];
      const last = hist[hist.length - 1];
      return Object.entries(last.lifts).map(([ex, sets]) => {
        const { work, warm } = splitWarmups(sets);
        const [lo, hi] = rangeFor(track, ex);
        const gs = groups(work);
        const primaryW = maxBy(gs, (kv) => [kv[1].length, kv[0]])[0];
        const recs = gs.map(([w, reps]) => {
          const r = recommendGroup(ex, w, reps, lo, hi);
          r.last = reps; r.last_weight = w; r.primary = w === primaryW;
          return r;
        });
        return { exercise: ex, range: [lo, hi], warmups: warm, groups: recs, progress: progress(hist, ex) };
      });
    }

    const f1 = (x) => x.toFixed(1);
    function sessionFlags(sessions, idx, regressPct = 20) {
      const cur = sessions[idx];
      let prev = null;
      for (let i = idx - 1; i >= 0; i--) if (sessions[i].title === cur.title) { prev = sessions[i]; break; }
      const flags = [];
      if (!prev) return flags;
      for (const ex of Object.keys(prev.lifts)) {
        if (!(ex in cur.lifts)) flags.push(["skipped", ex, `was in ${prev.date} ${cur.title}, missing on ${cur.date}`]);
      }
      for (const [ex, sets] of Object.entries(cur.lifts)) {
        if (!(ex in prev.lifts)) continue;
        const cw = splitWarmups(sets).work, pw = splitWarmups(prev.lifts[ex]).work;
        if (cw.length < pw.length) flags.push(["fewer_sets", ex, `${pw.length} -> ${cw.length} working sets`]);
        const cg = new Map(groups(cw)), pg = new Map(groups(pw));
        const mainW = maxBy([...cg.keys()], (w) => [cg.get(w).length, w]);
        if (pg.has(mainW) && cg.get(mainW).length >= 2 && pg.get(mainW).length >= 2) {
          const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
          const cm = avg(cg.get(mainW)), pm = avg(pg.get(mainW));
          const drop = ((pm - cm) / pm) * 100;
          if (drop >= regressPct) flags.push(["regression", ex,
            `${mainW} ${cfg.unit || "lb"}: avg ${f1(pm)} -> ${f1(cm)} reps/set (-${drop.toFixed(0)}%)`]);
        }
      }
      return flags;
    }

    const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
    function liftingStreak(sessions) {
      const days = [...new Set(sessions.filter((s) => Object.keys(s.lifts).length).map((s) => s.date))]
        .sort().map(day);
      if (!days.length) return [0, null];
      let streak = 1;
      for (let i = days.length - 1; i > 0; i--) { if (days[i] - days[i - 1] === 1) streak++; else break; }
      return [streak, days[days.length - 1]];
    }

    // fractional sets: primary muscle 1.0 per working set, secondary 0.5
    function weeklyVolume(sessions, end, days = 7) {
      const e = day(end), st = e - (days - 1), vol = {};
      for (const s of sessions) {
        const d = day(s.date);
        if (d < st || d > e) continue;
        for (const [ex, sets] of Object.entries(s.lifts)) {
          const n = splitWarmups(sets).work.length;
          const [prim, sec] = musclesFor(ex);
          prim.forEach((m) => { vol[m] = (vol[m] || 0) + n; });
          sec.forEach((m) => { vol[m] = (vol[m] || 0) + 0.5 * n; });
        }
      }
      return vol;
    }

    // Weekly sets per muscle for up to `weeks` 7-day windows ending at `end`, oldest first.
    // Windows that start before the first logged workout are left out, so missing
    // history never reads as zero training. The current window is always included.
    function weeklyTrend(sessions, end, weeks = 8) {
      const first = Math.min(...sessions.map((s) => day(s.date)));
      const iso = (d) => new Date(d * 86400000).toISOString().slice(0, 10);
      const windows = [];
      for (let k = 0; k < weeks; k++) {
        const e = day(end) - 7 * k;
        if (k > 0 && e - 6 < first) break;
        windows.unshift(weeklyVolume(sessions, iso(e)));
      }
      const out = {};
      Object.keys(cfg.targets).forEach((m) => { out[m] = windows.map((v) => v[m] || 0); });
      return out;
    }

    // For the 30-day view: each day's 7-day set count, and the average sets a week
    // over the whole period. Days before there was a full week of history are left out.
    function monthTrend(sessions, end, span = 30) {
      const first = Math.min(...sessions.map((s) => day(s.date))), e = day(end);
      const iso = (d) => new Date(d * 86400000).toISOString().slice(0, 10);
      const dates = [], windows = [];
      for (let d = e - (span - 1); d <= e; d++) {
        if (d < e && d - 6 < first) continue;
        dates.push(iso(d)); windows.push(weeklyVolume(sessions, iso(d)));
      }
      const n = Math.max(7, Math.min(span, e - first + 1));
      const total = weeklyVolume(sessions, end, n);
      const out = {};
      Object.keys(cfg.targets).forEach((m) => {
        out[m] = { daily: windows.map((v) => v[m] || 0), avg: Math.round((total[m] || 0) * 70 / n) / 10 };
      });
      return { dates, days: n, muscles: out };
    }

    function volumeReport(sessions, end, days = 7) {
      const vol = weeklyVolume(sessions, end, days);
      // under a week of history, a short count is not yet "below range"
      const early = day(end) - Math.min(...sessions.map((s) => day(s.date))) < 6;
      const rows = Object.entries(cfg.targets).map(([m, [lo, hi]]) => {
        const v = vol[m] || 0;
        // with no minimum there is nothing to hit, so never claim it is "in range"
        return [m, v, lo, hi, v > hi ? "high" : lo === 0 ? "optional" : v < lo ? (early ? "early" : "low") : "ok"];
      });
      return rows.sort((a, b) => ((a[4] !== "low" && a[4] !== "early") - (b[4] !== "low" && b[4] !== "early")) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    }

    function readiness(sessions, idx) {
      idx = idx === undefined ? sessions.length - 1 : idx;
      const cur = sessions[idx];
      const flags = sessionFlags(sessions, idx);
      const [streak] = liftingStreak(sessions.slice(0, idx + 1));
      const reg = flags.filter((f) => f[0] === "regression");
      const skipped = flags.filter((f) => f[0] === "skipped");
      const fewer = flags.filter((f) => f[0] === "fewer_sets");
      let score = 0; const reasons = [];
      if (streak >= 10) { score += 2; reasons.push(`${streak} lifting days in a row with no full rest day`); }
      else if (streak >= 7) { score += 1; reasons.push(`${streak} lifting days in a row`); }
      if (reg.length >= 2) { score += 2; reasons.push(`${reg.length} lifts dropped 20%+ in reps at the same weight`); }
      else if (reg.length === 1) { score += 1; reasons.push("1 lift dropped 20%+ in reps at the same weight"); }
      if (skipped.length + fewer.length >= 3) {
        score += 1; reasons.push(`${skipped.length} lifts skipped and ${fewer.length} cut short vs last time`);
      }
      let call = score >= 4 ? "rest" : score >= 2 ? "watch" : "go";
      if (streak >= 14) { call = "rest"; score = Math.max(score, 4); }
      else if (streak >= 10 && call === "go") call = "watch";
      return { call, score, reasons, flags, streak, date: cur.date };
    }

    // What to do about that call today. daysSince = calendar days since the last lifting day.
    function restAdvice(call, daysSince) {
      const off = Math.max(0, daysSince - 1); // full days without lifting since then
      if (off >= 1) return { call: "go", advice: `You've had ${off} rest day${off === 1 ? "" : "s"} since your last session, so you're fine to train.` };
      const day = daysSince === 0 ? "tomorrow" : "today";
      if (call === "rest") return { call, advice: `Take ${day} off.` };
      if (call === "watch") return { call, advice: `Consider taking ${day} off, especially if you feel run down.` };
      return { call, advice: "No rest day needed right now." };
    }

    return { restAdvice, weeklyTrend, monthTrend,splitWarmups, groups, nextTargets, sessionFlags, liftingStreak, weeklyVolume,
      volumeReport, readiness, jumpFor, rangeFor };
  }

  const api = { makeCoach };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Coach = api;
})(typeof window !== "undefined" ? window : globalThis);
