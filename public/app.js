(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const TZ = (Intl.DateTimeFormat().resolvedOptions().timeZone) || "UTC";
  const nice = (d) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const ACTION = { add_reps: "+ reps", add_weight: "+ weight", reduce_weight: "\u2212 weight" };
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
    const r = S.readiness;
    $("ready").innerHTML =
      '<div><span class="badge ' + r.call + '">' + r.call.toUpperCase() + "</span>" +
      '<div class="big">' + ({ go: "Train", watch: "Train, but watch it", rest: "Time to rest" }[r.call]) + "</div></div>" +
      '<div style="flex:1;min-width:240px"><div>As of ' + nice(r.date) + ": " + r.streak + " lifting day" + (r.streak === 1 ? "" : "s") + " in a row.</div><div><strong>" + esc(r.advice) + "</strong></div>" +
      (r.reasons.length ? "<ul>" + r.reasons.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" : "<div class='why'>No warning signs.</div>") + "</div>";
  }

  function renderTabs() {
    $("tabs").innerHTML = S.tracks.map((t, i) =>
      '<button class="tab" role="tab" aria-selected="' + (t.title === current) + '" data-t="' + esc(t.title) + '">' + esc(t.title) +
      "<small>" + nice(t.lastDate) + (i === 0 && S.tracks.length > 1 ? " \u00b7 longest ago" : "") + "</small></button>").join("");
    $("tabs").querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => { current = b.dataset.t; renderTrack(); }));
  }

  const reps = (a) => a.join(", ");
  function renderRows(track) {
    const u = S.unit;
    $("rows").innerHTML = track.targets.map((t) => {
      const prim = t.groups.find((g) => g.primary), rest = t.groups.filter((g) => !g.primary);
      const cell = (fn) => "<div>" + fn(prim) + "</div>" + rest.map((g) => '<div class="also">' + fn(g) + "</div>").join("");
      const warm = t.warmups.length ? '<span class="meta">warm-up: ' + t.warmups.map((w) => w[0] + "\u00d7" + w[1]).join(", ") + "</span>" : "";
      return "<tr><td class='ex'>" + esc(t.exercise) +
        '<span class="meta">range <button class="edit" data-k="range" data-ex="' + esc(t.exercise) + '">' + t.range[0] + "-" + t.range[1] + "</button>" +
        ' \u00b7 jump <button class="edit" data-k="jump" data-ex="' + esc(t.exercise) + '">' + t.jump + " " + u + "</button></span>" + warm + "</td>" +
        "<td class='num'>" + cell((g) => g.last_weight + " " + u + " \u00d7 " + reps(g.last)) + "</td>" +
        "<td class='num'>" + cell((g) => "<strong>" + g.weight + " " + u + " \u00d7 " + reps(g.target) + "</strong>" +
          '<span class="chip ' + g.action + '">' + ACTION[g.action] + "</span>") + "</td>" +
        "<td class='why hide'>" + esc(prim.why.replace(/ lb\b/g, " " + u)) + "</td></tr>";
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
    $("flag-for").textContent = "(" + track.title + ", " + nice(track.lastDate) + " vs. the one before)";
    const LABEL = { regression: "Dropped", skipped: "Skipped", fewer_sets: "Fewer sets" };
    $("flags").innerHTML = track.flags.length
      ? track.flags.map((f) => '<li><span class="kind ' + f[0] + '">' + LABEL[f[0]] + "</span> <strong>" + esc(f[1]) + "</strong>, " + esc(f[2]) + "</li>").join("")
      : "<li class='why'>Nothing flagged.</li>";
  }

  function renderVolume() {
    const max = 32;
    $("h-vol").textContent = "Hard sets per muscle, 7 days to " + nice(S.volumeEnd);
    $("vol").innerHTML = S.volume.map(([m, v, lo, hi, st]) =>
      "<div>" + esc(m) + "</div>" +
      '<div class="track" role="img" aria-label="' + esc(m) + ": " + v + " sets, typical " + lo + " to " + hi + '">' +
      '<div class="tband" style="left:' + (lo / max * 100) + "%;width:" + ((hi - lo) / max * 100) + '%"></div>' +
      '<div class="fill ' + st + '" style="width:' + Math.min(100, v / max * 100) + '%"></div></div>' +
      '<div class="st ' + st + '">' + v + " \u00b7 " + st + "</div>").join("");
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
    $("source").textContent = S.sessionCount + " sessions in the last " + S.windowDays + " days. Weights in " + S.unit + ".";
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
