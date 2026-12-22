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
  let S = null, current = null, lastSeen = null, busy = false;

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

  function showLanding() {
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
      stat(S.sessionCount, "workouts in " + S.windowDays + " days") + "</div>";
  }

  function renderTabs() {
    $("tabs").innerHTML = S.tracks.map((t, i) =>
      '<button class="tab" role="tab" aria-selected="' + (t.title === current) + '" data-t="' + esc(t.title) + '">' + esc(t.title) +
      "<small>" + nice(t.lastDate) + (i === 0 && S.tracks.length > 1 ? " \u00b7 longest ago" : "") + "</small></button>").join("");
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
      return '<article class="lift"><div class="lift-top"><h3>' + esc(t.exercise) + "</h3>" +
        '<span class="chip ' + prim.action + '">' + ACTION[prim.action] + "</span></div>" +
        next(prim, "") + others.map((g) => next(g, " also")).join("") + warm +
        '<div class="meta">Rep range ' + edit("range", t.exercise, t.range[0] + "-" + t.range[1]) +
        " \u00a0 Jump " + edit("jump", t.exercise, t.jump + " " + u) + "</div></article>";
    }).join("");
    $("rows").querySelectorAll(".edit").forEach((b) => b.addEventListener("click", () => startEdit(b, track)));
  }

  function startEdit(btn, track) {
    const ex = btn.dataset.ex, isRange = btn.dataset.k === "range";
    const t = track.targets.find((x) => x.exercise === ex);
    const input = document.createElement("input");
    input.className = "edit-in";
    input.value = isRange ? t.range[0] + "-" + t.range[1] : String(t.jump);
    input.setAttribute("aria-label", isRange ? "Rep range, like 6-8" : "Weight jump");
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
    $("flag-for").textContent = track.title + " on " + nice(track.lastDate) + ", compared with the time before";
    const LABEL = { regression: "Reps dropped", skipped: "Skipped", fewer_sets: "Fewer sets" };
    $("flags").innerHTML = track.flags.length
      ? track.flags.map((f) => '<li><span class="kind ' + f[0] + '">' + LABEL[f[0]] + "</span><strong>" + esc(f[1]) + "</strong><br>" + esc(f[2].replace("->", "\u2192")) + "</li>").join("")
      : '<li class="clear">Nothing to flag.</li>';
  }

  function renderVolume() {
    const max = 32, WORD = { low: "below range", ok: "in range", high: "above range" };
    $("h-vol").textContent = "Sets per muscle, week to " + nice(S.volumeEnd);
    $("vol").innerHTML = S.volume.filter((r) => r[1] > 0).map(([m, v, lo, hi, st]) =>
      '<div class="row"><div>' + esc(title(m)) + "</div>" +
      '<div class="bar" role="img" aria-label="' + esc(m) + ": " + v + " sets, typical " + lo + " to " + hi + '">' +
      '<div class="band" style="left:' + (lo / max * 100) + "%;width:" + ((hi - lo) / max * 100) + '%"></div>' +
      '<div class="fill ' + st + '" style="width:' + Math.min(100, v / max * 100) + '%"></div></div>' +
      '<div class="st ' + st + '">' + v + " sets \u00b7 <b>" + WORD[st] + "</b></div></div>").join("");
    const none = S.volume.filter((r) => r[1] === 0 && r[4] === "low").map((r) => r[0]);
    $("vol-none").textContent = none.length ? "Not trained this week: " + none.join(", ") + "." : "";
  }

  function renderTrack() {
    const track = S.tracks.find((t) => t.title === current) || S.tracks[0];
    current = track.title; renderTabs(); renderRows(track); renderFlags(track);
  }

  function render() {
    $("landing").hidden = true; $("app").hidden = false;
    if (S.empty) {
      $("source").textContent = "Connected, but no weight-and-reps workouts in the last 90 days yet. Log one in Hevy and it will show up here.";
      $("app").hidden = true; return;
    }
    $("source").textContent = "Based on your last " + S.windowDays + " days in Hevy.";
    renderReady(); renderVolume();
    if (!S.tracks.some((t) => t.title === current)) current = S.tracks[0].title;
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
      else { toast(e.message); }
    } finally { busy = false; }
  }

  load();
  setInterval(() => { if (!document.hidden && S) load(); }, 45000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && S) load(); });
})();
