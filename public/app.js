(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const TZ = (Intl.DateTimeFormat().resolvedOptions().timeZone) || "UTC";
  const nice = (d) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const ACTION = { add_reps: "Add reps", add_weight: "Add weight", reduce_weight: "Go lighter" };
  const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const MSG = {
    declined: "You declined the connection, so nothing was shared.",
    state: "That sign-in link expired or didn't match. Please try again.",
    token: "Hevy didn't accept the sign-in. Please try again.",
  };
  let S = null, current = null, lastSeen = null, busy = false, showAll = false, openMuscle = null;
  // tabs follow the current routine folder unless "Show all" is on
  const visible = () => (showAll ? S.tracks : S.tracks.filter((t) => t.inFolder));

  async function api(path, opts) {
    const r = await fetch(path, Object.assign({ credentials: "same-origin" }, opts));
    if (r.status === 401) { const e = new Error("auth"); e.auth = true; throw e; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Request failed");
    return j;
  }
  const post = (path, obj) => api(path, {
    method: "POST", headers: { "content-type": "application/json", "x-requested-with": "coach" }, body: JSON.stringify(obj || {}),
  });

  function toast(text) {
    const t = $("toast"); t.textContent = text; t.hidden = false;
    clearTimeout(toast.id); toast.id = setTimeout(() => { t.hidden = true; }, 5000);
  }

  function status(heading, text, retry) {
    $("status").hidden = !heading;
    $("status-h").textContent = heading || ""; $("status-p").textContent = text || "";
    $("status-retry").hidden = !retry;
  }

  function showLanding() {
    status();
    $("landing").hidden = false; $("app").hidden = true; $("who").hidden = true;
    const m = new URLSearchParams(location.search).get("msg");
    $("msg").textContent = MSG[m] || "";
  }

  function renderWho() {
    const u = S.user, el = $("who");
    el.hidden = false;
    el.innerHTML = (u.pic ? '<img alt="" src="' + esc(u.pic) + '">' : "") + "<span>" + esc(u.username || "") + "</span>" +
      '<span class="seg" role="group" aria-label="Units"><button data-u="lb" aria-pressed="' + (S.unit === "lb") + '">lb</button>' +
      '<button data-u="kg" aria-pressed="' + (S.unit === "kg") + '">kg</button></span>' +
      '<button class="ghost" id="b-refresh">Refresh</button><button class="ghost" id="b-out">Disconnect</button>';
    el.querySelectorAll("[data-u]").forEach((b) => b.addEventListener("click", async () => {
      if (b.dataset.u === S.unit) return;
      await post("/api/settings", { unit: b.dataset.u }); load();
    }));
    $("b-refresh").addEventListener("click", () => load(true));
    $("b-out").addEventListener("click", async () => {
      if (!confirm("Disconnect and delete your data from this app? You can reconnect any time.")) return;
      await post("/disconnect"); location.href = "/";
    });
  }

  function renderReady() {
    const r = S.readiness, el = $("ready");
    const stat = (value, label) => '<div class="stat"><b>' + value + "</b><span>" + label + "</span></div>";
    el.className = "today " + r.call;
    el.innerHTML =
      '<p class="eyebrow">Today</p>' +
      '<p class="headline">' + ({ go: "Good to train", watch: "Train, but watch it", rest: "Time to rest" }[r.call]) + "</p>" +
      '<p class="advice">' + esc(r.advice) + "</p>" +
      (r.reasons.length ? "<ul>" + r.reasons.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" : "") +
      '<div class="stats">' + stat(nice(r.date), "last workout") +
      stat(r.streak, "lifting day" + (r.streak === 1 ? "" : "s") + " in a row") +
      stat(S.sessionCount, "workout" + (S.sessionCount === 1 ? "" : "s") + " in " + S.windowDays + " days") + "</div>";
  }

  function flagged(t) {
    const n = t.targets.filter((x) => x.progress).length;
    return n ? '<small class="slip">' + n + " to check</small>" : "";
  }

  function renderTabs() {
    const list = visible(), hidden = S.tracks.filter((t) => !t.inFolder).length;
    $("tabs").innerHTML = list.map((t, i) =>
      '<button class="tab" role="tab" aria-selected="' + (t.title === current) + '" data-t="' + esc(t.title) + '">' + esc(t.title) +
      "<small>" + nice(t.lastDate) + (i === 0 && list.length > 1 ? " \u00b7 longest ago" : "") + "</small>" + flagged(t) + "</button>").join("") +
      (hidden ? '<button class="ghost" id="b-all">' + (showAll ? "Current folder only" : "Show all (" + hidden + " more)") + "</button>" : "");
    if (hidden) $("b-all").addEventListener("click", () => { showAll = !showAll; renderTrack(); });
    $("tabs").querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => { current = b.dataset.t; renderTrack(); }));
  }

  function renderRows(track) {
    const u = S.unit;
    const next = (g, extra) => '<div class="next' + extra + '"><span class="weight">' + g.weight + " " + u + "</span>" +
      g.target.map((n) => '<span class="rep">' + n + "</span>").join("") + "</div>" +
      '<div class="last">Last time ' + g.last_weight + " " + u + " \u00d7 " + g.last.join(", ") + "</div>";
    const edit = (kind, ex, text) => '<button class="edit" data-k="' + kind + '" data-ex="' + esc(ex) + '">' + text + "</button>";
    $("rows").innerHTML = track.targets.map((t) => {
      const prim = t.groups.find((g) => g.primary), others = t.groups.filter((g) => !g.primary);
      const warm = t.warmups.length ? '<div class="last">Warm-up ' + t.warmups.map((w) => w[0] + " \u00d7 " + w[1]).join(", ") + "</div>" : "";
      const p = t.progress;
      return '<article class="lift' + (p ? " " + p.kind : "") + '"><div class="lift-top"><h3>' + esc(t.exercise) + "</h3>" +
        '<span class="chip ' + prim.action + '">' + ACTION[prim.action] + "</span></div>" +
        (p ? '<p class="slip">' + (p.kind === "down" ? "\u2193 " : "\u2192 ") + esc(p.text) + "</p>" : "") +
        next(prim, "") + others.map((g) => next(g, " also")).join("") + warm + "</article>";
    }).join("");
    $("adjust-list").innerHTML = track.targets.map((t) =>
      "<li><span>" + esc(t.exercise) + "</span>" +
      "<span>Reps " + edit("range", t.exercise, t.range[0] + "-" + t.range[1]) + "</span>" +
      "<span>Weight increment " + edit("jump", t.exercise, t.jump + " " + u) + "</span></li>").join("");
    $("adjust-list").querySelectorAll(".edit").forEach((b) => b.addEventListener("click", () => startEdit(b, track)));
  }

  function startEdit(btn, track) {
    const ex = btn.dataset.ex, isRange = btn.dataset.k === "range";
    const t = track.targets.find((x) => x.exercise === ex);
    const input = document.createElement("input");
    input.className = "edit-in";
    input.value = isRange ? t.range[0] + "-" + t.range[1] : String(t.jump);
    input.setAttribute("aria-label", isRange ? "Rep range, like 6-8" : "Weight increment");
    btn.replaceWith(input); input.focus(); input.select();
    let done = false;
    const finish = async (commit) => {
      if (done) return; done = true;
      if (!commit) return renderRows(track);
      const v = input.value.trim();
      try {
        if (isRange) {
          if (v === "") await post("/api/settings", { range: { track: track.title, exercise: ex, lo: null } });
          else {
            const m = v.match(/^(\d{1,2})\s*[-\u2013]\s*(\d{1,2})$/);
            if (!m) throw new Error("Type a range like 6-8");
            await post("/api/settings", { range: { track: track.title, exercise: ex, lo: +m[1], hi: +m[2] } });
          }
        } else if (v === "") await post("/api/settings", { jump: { exercise: ex, value: null } });
        else {
          const n = parseFloat(v);
          if (!(n > 0)) throw new Error("Type a number like 5");
          await post("/api/settings", { jump: { exercise: ex, value: n } });
        }
        await load();
      } catch (e) { toast(e.message); renderRows(track); }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); });
    input.addEventListener("blur", () => finish(true));
  }

  function renderFlags(track) {
    $("flag-for").textContent = track.title + " on " + nice(track.lastDate) + (track.first ? "" : ", compared with the time before");
    const LABEL = { regression: "Reps dropped", skipped: "Skipped", fewer_sets: "Fewer sets", down: "Went down" };
    // lifts marked "down" on the cards belong here too, unless a flag already names them
    const named = track.flags.map((f) => f[1]);
    const flags = track.flags.concat(track.targets.filter((t) => t.progress && t.progress.kind === "down" && !named.includes(t.exercise))
      .map((t) => ["down", t.exercise, t.progress.text]));
    $("flags").innerHTML = flags.length
      ? flags.map((f) => '<li><span class="kind ' + f[0] + '">' + LABEL[f[0]] + "</span><strong>" + esc(f[1]) + "</strong><br>" + esc(f[2].replace("->", "\u2192").replace(/\d{4}-\d{2}-\d{2}/g, nice)) + "</li>").join("")
      : '<li class="clear">' + (track.first ? "First one logged, so there is nothing to compare yet." : "Nothing to flag.") + "</li>";
  }

  // One small line per muscle: its own scale from zero, dashed line at the bottom of the range.
  function spark(values, lo, st) {
    if (values.length < 2) return '<div class="spark none"></div>';
    const w = 100, h = 34, top = Math.max(lo, ...values, 1) * 1.1;
    const x = (i) => 3 + (i * (w - 6)) / (values.length - 1), y = (v) => h - 3 - (v / top) * (h - 6);
    const avg = (a) => a.reduce((p, q) => p + q, 0) / a.length;
    let word = "";
    if (values.length >= 4) {
      const before = avg(values.slice(0, -2)), now = avg(values.slice(-2));
      word = now > before * 1.2 ? "\u2191 rising" : now < before * 0.8 ? "\u2193 falling" : "steady";
    }
    return '<div class="spark"><svg viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="Sets per week, oldest first: ' + values.join(", ") + '">' +
      (lo ? '<line class="floor" x1="0" x2="' + w + '" y1="' + y(lo) + '" y2="' + y(lo) + '"/>' : "") +
      '<polyline points="' + values.map((v, i) => x(i).toFixed(1) + "," + y(v).toFixed(1)).join(" ") + '"/>' +
      '<circle class="' + st + '" cx="' + x(values.length - 1) + '" cy="' + y(values[values.length - 1]).toFixed(1) + '" r="3"/></svg>' +
      "<small>" + word + "</small></div>";
  }

  // The opened card: 30 days of 7-day set counts, with the typical range and the average.
  function monthChart(lo, hi, month) {
    const d = month.daily, dates = S.monthDates;
    const top = Math.max(hi, month.avg, ...d, 1) * 1.1;
    const x = (i) => (d.length < 2 ? 100 : (i * 100) / (d.length - 1)), y = (v) => 100 - (v / top) * 100;
    const line = (v, cls) => '<line class="' + cls + '" x1="0" x2="100" y1="' + y(v) + '" y2="' + y(v) + '"/>';
    const tick = (v) => '<span style="top:' + y(v) + '%">' + v + "</span>";
    return '<div class="detail"><p class="avg">' + S.monthDays + "-day average: <b>" + month.avg + " sets a week</b></p>" +
      '<div class="plot"><div class="ticks">' + tick(hi) + (lo ? tick(lo) : "") + tick(0) + "</div>" +
      '<div class="area"><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Sets in the 7 days up to each date: ' + d.join(", ") + '">' +
      line(0, "base") + line(hi, "floor") + (lo ? line(lo, "floor") : "") + line(month.avg, "mean") +
      '<polyline points="' + d.map((v, i) => x(i).toFixed(2) + "," + y(v).toFixed(2)).join(" ") + '"/></svg>' +
      '<i class="dot" style="left:' + x(d.length - 1) + "%;top:" + y(d[d.length - 1]) + '%"></i></div></div>' +
      '<div class="dates"><span>' + nice(dates[0]) + "</span><span>" + nice(dates[dates.length - 1]) + "</span></div>" +
      '<p class="read" aria-live="polite">Touch the chart to see any day.</p>' +
      '<p class="key"><span class="k-line">Sets in the past 7 days</span><span class="k-mean">Average</span><span class="k-floor">Typical range</span></p></div>';
  }

  // Move along the chart to read one day.
  function scrub(detail, month) {
    const area = detail.querySelector(".area"), dot = area.querySelector(".dot");
    const top = parseFloat(dot.style.top), last = month.daily[month.daily.length - 1];
    const hi = Math.max(1, month.daily.length - 1);
    const scale = top < 100 && last ? (100 - top) / last : null;
    const move = (e) => {
      const r = area.getBoundingClientRect();
      const i = Math.max(0, Math.min(month.daily.length - 1, Math.round(((e.clientX - r.left) / r.width) * hi)));
      const v = month.daily[i];
      const pts = area.querySelector("polyline").getAttribute("points").split(" ")[i].split(",");
      dot.style.left = pts[0] + "%"; dot.style.top = pts[1] + "%";
      detail.querySelector(".read").textContent = nice(S.monthDates[i]) + ": " + v + (v === 1 ? " set" : " sets") + " in the past 7 days";
    };
    area.addEventListener("pointerdown", move);
    area.addEventListener("pointermove", move);
  }

  function renderVolume() {
    const max = 32, WORD = { low: "below range", ok: "in range", high: "above range", optional: "optional", early: "so far" };
    $("h-vol").textContent = "Sets per muscle, week to " + nice(S.volumeEnd);
    const trained = (r) => r[1] > 0 || r[5].some((v) => v > 0);
    const weeks = S.volume.length ? S.volume[0][5].length : 0;
    $("vol-trend").textContent = weeks < 2 ? "Trend lines appear after two weeks of workouts."
      : "Lines show the last " + weeks + " weeks, oldest to newest. The dashed line is the bottom of the typical range. Tap a muscle for its last 30 days.";
    $("vol").innerHTML = S.volume.filter(trained).map(([m, v, lo, hi, st, trend, month]) =>
      '<div class="row' + (m === openMuscle ? " open" : "") + '" data-m="' + esc(m) + '"><button class="name" aria-expanded="' + (m === openMuscle) + '">' + esc(title(m)) + "</button>" + spark(trend, lo, st) +
      '<div class="bar" role="img" aria-label="' + esc(m) + ": " + v + " sets, typical " + lo + " to " + hi + '">' +
      '<div class="band" style="left:' + (lo / max * 100) + "%;width:" + ((hi - lo) / max * 100) + '%"></div>' +
      '<div class="fill ' + st + '" style="width:' + Math.min(100, v / max * 100) + '%"></div></div>' +
      '<div class="st ' + st + '">' + v + (v === 1 ? " set" : " sets") + " \u00b7 <b>" + WORD[st] + "</b></div>" +
      (m === openMuscle ? monthChart(lo, hi, month) : "") + "</div>").join("");
    $("vol").querySelectorAll(".row").forEach((row) => {
      const m = row.dataset.m, detail = row.querySelector(".detail");
      if (detail) scrub(detail, S.volume.find((r) => r[0] === m)[6]);
      row.addEventListener("click", (e) => {
        if (e.target.closest(".detail")) return;
        openMuscle = openMuscle === m ? null : m;
        renderVolume();
        const now = $("vol").querySelector('[data-m="' + m + '"]');
        now.querySelector(".name").focus({ preventScroll: true });
        now.scrollIntoView({ block: "nearest" });
      });
    });
    const none = S.volume.filter((r) => !trained(r) && (r[4] === "low" || r[4] === "early")).map((r) => r[0]);
    $("vol-none").textContent = none.length ? "No sets logged for: " + none.join(", ") + "." : "";
  }

  function renderTrack() {
    const track = visible().find((t) => t.title === current) || visible()[0];
    current = track.title; renderTabs(); renderRows(track); renderFlags(track);
  }

  function render() {
    $("landing").hidden = true; $("app").hidden = false; status();
    if (S.empty) {
      $("source").textContent = "Connected to Hevy.";
      status("No lifts to work from yet", "There are no weight-and-reps workouts in your last 90 days. Save one in Hevy and it will show up here.");
      $("app").hidden = true; return;
    }
    $("source").textContent = "Based on your last " + S.windowDays + " days in Hevy.";
    renderReady(); renderVolume();
    renderTrack();
  }

  async function load(manual) {
    if (busy) return; busy = true;
    try {
      const s = await api("/api/state?tz=" + encodeURIComponent(TZ) + (manual ? "&refresh=1" : ""));
      const fresh = lastSeen !== null && s.lastWorkoutAt && s.lastWorkoutAt !== lastSeen;
      S = s; lastSeen = s.lastWorkoutAt || 0;
      renderWho(); render();
      if (fresh) toast("New workout synced" + (s.latest ? ": " + s.latest.title : "") + ". Targets updated.");
      else if (manual) toast("Up to date.");
    } catch (e) {
      if (e.auth) showLanding();
      else if (S) toast(e.message);
      else status("Couldn't load your workouts", "Hevy may be busy. Wait a minute, then try again.", true);
    } finally { busy = false; }
  }

  $("status-retry").addEventListener("click", () => { status("Loading your workouts\u2026", "This can take a few seconds."); load(); });
  load();
  setInterval(() => { if (!document.hidden && S) load(); }, 45000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && S) load(); });
})();
