"use strict";
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { start } = require("./mock-hevy.js");
const assert = require("assert");

const MP = 4310, SP = 4311, BASE = "http://localhost:" + SP;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cookie = {};
const cj = () => Object.entries(cookie).map(([k, v]) => k + "=" + v).join("; ");
function absorb(res) {
  (res.headers.getSetCookie() || []).forEach((c) => {
    const [kv] = c.split(";"); const i = kv.indexOf("="); const k = kv.slice(0, i), v = kv.slice(i + 1);
    if (/Max-Age=0/.test(c)) delete cookie[k]; else cookie[k] = v;
  });
}
async function req(p, o = {}) {
  const res = await fetch(BASE + p, Object.assign({ redirect: "manual" }, o, { headers: Object.assign({ cookie: cj() }, o.headers) }));
  absorb(res); return res;
}
const ok = (m) => console.log("  ok  " + m);

(async () => {
  const mock = await start(MP);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coach-"));
  const env = Object.assign({}, process.env, {
    PORT: SP, BASE_URL: BASE, HEVY_CLIENT_ID: "cid", HEVY_CLIENT_SECRET: "sec", DATA_DIR: dir,
    HEVY_AUTH_URL: `http://localhost:${MP}/oauth/authorize`, HEVY_TOKEN_URL: `http://localhost:${MP}/api/token`, HEVY_API_BASE: `http://localhost:${MP}/v1`, CONNECTION_CHECK_MS: "1000",
  });
  const proc = spawn("node", [path.join(__dirname, "..", "server.js")], { env, stdio: ["ignore", "pipe", "inherit"] });
  proc.stdout.on("data", () => {});
  await sleep(700);
  let failed = false;
  try {
    // page + auth gate
    let r = await req("/"); assert.equal(r.status, 200); assert((await r.text()).includes("<h1>Next Rep</h1>")); ok("page serves");
    assert((await (await req("/")).text()).includes("what it can't know")); ok("page explains its limits");
    r = await req("/app.js"); assert.equal(r.status, 200); ok("app.js serves");
    new (require("vm").Script)(require("fs").readFileSync(require("path").join(__dirname, "..", "public", "app.js"), "utf8")); ok("app.js has no syntax errors");
    r = await req("/space-grotesk.woff2"); assert.equal(r.status, 200); assert.equal(Buffer.from(await r.arrayBuffer()).toString("latin1", 0, 4), "wOF2"); ok("font serves from our own domain");
    r = await req("/api/state"); assert.equal(r.status, 401); ok("state needs sign-in");

    // sign in
    r = await req("/login"); assert.equal(r.status, 302);
    const authUrl = new URL(r.headers.get("location"));
    assert.equal(authUrl.searchParams.get("client_id"), "cid");
    assert.equal(authUrl.searchParams.get("redirect_uri"), BASE + "/oauth/callback");
    assert(authUrl.searchParams.get("state").length >= 16); ok("login redirect has client_id, redirect_uri, state");
    const hop = await fetch(authUrl, { redirect: "manual" });
    const cb = new URL(hop.headers.get("location"));
    // wrong state is rejected
    const bad = await req(cb.pathname + "?code=" + cb.searchParams.get("code") + "&state=nope");
    assert.equal(bad.headers.get("location"), "/?msg=state"); ok("bad state rejected");
    // (state cookie was consumed; log in again)
    r = await req("/login"); const a2 = new URL(r.headers.get("location"));
    const hop2 = await fetch(a2, { redirect: "manual" }); const cb2 = new URL(hop2.headers.get("location"));
    r = await req(cb2.pathname + cb2.search); assert.equal(r.headers.get("location"), "/"); assert(cookie.sid); ok("callback exchanges code and sets session");
    // declined
    r = await req("/login"); r = await req("/oauth/callback?error=access_denied&state=x"); assert.equal(r.headers.get("location"), "/?msg=declined"); ok("decline handled");

    // state
    r = await req("/api/state?tz=America/Detroit"); assert.equal(r.status, 200);
    let s = await r.json();
    assert(s.tracks.length >= 5, "tracks: " + s.tracks.map((t) => t.title)); assert(!s.tracks.some((t) => t.title === "Dodge Park"));
    assert(s.readiness && s.volume.length); assert.equal(s.user.username, "test_lifter");
    const ct = s.tracks.find((t) => t.title === "CT");
    const inc = ct.targets.find((t) => t.exercise.startsWith("Incline"));
    assert(inc.groups[0].target.length >= 1);
    ok("state: " + s.tracks.map((t) => t.title).join(",") + " | readiness " + s.readiness.call + " | streak " + s.readiness.streak);
    console.log("      CT incline:", JSON.stringify(inc.groups.map((g) => [g.last_weight, g.last, "->", g.weight, g.target, g.action])), "range", inc.range);
    assert(s.volume.some((v) => v[0] === "chest"));

    // weekly trend: oldest first, no zeros for time before the first workout
    const c2 = require("../lib/coach.js").makeCoach({ targets: { chest: [10, 20] }, musclesFor: () => [["chest"], []] });
    const at = (date, n) => ({ date, title: "A", lifts: { Press: Array(n).fill([100, 8]) } });
    assert.deepEqual(c2.weeklyTrend([at("2026-03-01", 2), at("2026-03-15", 4)], "2026-03-15").chest, [0, 4]);
    assert.deepEqual(c2.weeklyTrend([at("2026-03-02", 2), at("2026-03-08", 1), at("2026-03-15", 4)], "2026-03-15").chest, [3, 4]);
    assert.deepEqual(c2.weeklyTrend([at("2026-03-15", 4)], "2026-03-15").chest, [4]);
    assert(s.volume.every((v) => Array.isArray(v[5]) && v[5][v[5].length - 1] === v[1])); ok("weekly trend matches this week's sets and skips unlogged history");
    const mt = c2.monthTrend([at("2026-03-01", 2), at("2026-03-15", 4)], "2026-03-15");
    assert.equal(mt.days, 15); assert.equal(mt.dates.length, 9); assert.equal(mt.dates[0], "2026-03-07");
    assert.deepEqual(mt.muscles.chest.daily, [2, 0, 0, 0, 0, 0, 0, 0, 4]); assert.equal(mt.muscles.chest.avg, 2.8);
    assert.equal(c2.monthTrend([at("2026-01-01", 1), at("2026-03-15", 30)], "2026-03-15").muscles.chest.avg, 7);
    assert(s.volume.every((v) => v[6].daily.length === s.monthDates.length && v[6].daily[v[6].daily.length - 1] === v[1])); ok("30-day view ends on this week's sets and averages per week");
    const c5 = require("../lib/coach.js").makeCoach({ targets: { glutes: [0, 16], chest: [10, 20] }, musclesFor: () => [["glutes"], []] });
    const vr = (n) => c5.volumeReport([{ date: "2026-03-01", title: "A", lifts: { X: Array(n).fill([50, 8]) } }], "2026-03-01").find((v) => v[0] === "glutes")[4];
    assert.deepEqual([vr(1), vr(20)], ["optional", "high"]); ok("a muscle with no minimum is never called in range");
    const st = (dates) => c5.volumeReport(dates.map((date) => ({ date, title: "A", lifts: { X: [[50, 8]] } })), dates[dates.length - 1]).find((v) => v[0] === "chest")[4];
    assert.deepEqual([st(["2026-03-01"]), st(["2026-02-01", "2026-03-01"])], ["early", "low"]); ok("under a week of history is not called below range");
    for (const f of ["/apple-touch-icon.png", "/og.png"]) { r = await req(f); assert.equal(r.status, 200); assert.equal(Buffer.from(await r.arrayBuffer()).toString("latin1", 1, 4), "PNG"); }
    assert((await (await req("/")).text()).includes('content="' + BASE + '/og.png"')); ok("home screen icon and link preview are served");
    const c6 = require("../lib/coach.js").makeCoach({ targets: {}, rangeFor: () => [8, 12], jumpFor: () => 5 });
    const prog = (...logs) => (c6.nextTargets(logs.map((sets, i) => ({ date: "2026-03-0" + (i + 1), title: "A", lifts: { Curl: sets } })), "A")[0].progress || {}).kind;
    const s3 = (w, a, b, c) => [[w, a], [w, b], [w, c]];
    assert.deepEqual([
      prog(s3(70, 9, 9, 9), s3(65, 12, 12, 12)), prog(s3(70, 9, 9, 9), s3(70, 9, 8, 8)), prog(s3(70, 9, 9, 9), [[70, 9], [70, 9]]),
      prog(s3(70, 9, 9, 9), s3(70, 9, 9, 9), s3(70, 9, 9, 8)),
      prog(s3(70, 9, 9, 9), s3(70, 9, 9, 9)), prog(s3(70, 9, 9, 9), s3(70, 9, 9, 9), s3(70, 10, 9, 9)), prog(s3(70, 12, 12, 12), s3(75, 8, 8, 8)),
    ], ["down", "down", "down", "stalled", undefined, undefined, undefined]); ok("lifts that dropped or stalled are called out, progress is not");
    r = await req("/favicon.svg"); assert.equal(r.status, 200); ok("favicon serves");

    // going lighter restarts at the bottom of the range, not the top
    const c4 = require("../lib/coach.js").makeCoach({ targets: {}, rangeFor: () => [8, 12], jumpFor: () => 5 });
    const deload = c4.nextTargets([{ date: "2026-03-01", title: "A", lifts: { Curl: [[70, 7], [70, 5], [70, 5], [70, 4]] } }], "A")[0].groups[0];
    assert.deepEqual([deload.action, deload.weight, deload.target], ["reduce_weight", 65, [8, 8, 8, 8]]); ok("go lighter targets the bottom of the range");

    // rest-day advice
    assert(s.readiness.advice);
    const { restAdvice } = require("../lib/coach.js").makeCoach({ targets: {} });
    assert.equal(restAdvice("rest", 0).advice, "Take tomorrow off.");
    assert.equal(restAdvice("rest", 1).advice, "Take today off.");
    assert(restAdvice("watch", 1).advice.startsWith("Consider taking today off"));
    assert.equal(restAdvice("go", 0).call, "go");
    assert.equal(restAdvice("rest", 3).call, "go"); assert(restAdvice("rest", 3).advice.includes("2 rest days")); ok("rest-day advice follows the call and time since last session");

    // range override
    r = await req("/api/settings", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "coach" }, body: JSON.stringify({ range: { track: "CT", exercise: inc.exercise, lo: 6, hi: 8 } }) });
    assert.equal(r.status, 200);
    s = await (await req("/api/state?tz=America/Detroit")).json();
    assert.deepEqual(s.tracks.find((t) => t.title === "CT").targets.find((t) => t.exercise === inc.exercise).range, [6, 8]); ok("range override applies");
    r = await req("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); assert.equal(r.status, 403); ok("settings POST needs the header");
    r = await req("/api/settings", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "coach" }, body: JSON.stringify({ range: { track: "CT", exercise: "x", lo: 9, hi: 3 } }) }); assert.equal(r.status, 400); ok("bad range rejected");
    // units
    await req("/api/settings", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "coach" }, body: JSON.stringify({ unit: "kg" }) });
    s = await (await req("/api/state?tz=America/Detroit")).json(); assert.equal(s.unit, "kg");
    const w65 = s.tracks.find((t) => t.title === "CT").targets.find((t) => t.exercise.startsWith("Incline")).groups[0].last_weight;
    assert(Math.abs(w65 - 29.5) < 0.6, "65 lb ~ 29.5 kg, got " + w65); ok("kg mode converts (65 lb -> " + w65 + " kg)");
    await req("/api/settings", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "coach" }, body: JSON.stringify({ unit: "lb" }) });

    // a custom jump belongs to the unit it was typed in
    const set = (body) => req("/api/settings", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "coach" }, body: JSON.stringify(body) });
    const jumpNow = async () => (await (await req("/api/state?tz=America/Detroit")).json()).tracks.find((t) => t.title === "CT").targets.find((t) => t.exercise === inc.exercise).jump;
    await set({ jump: { exercise: inc.exercise, value: 10 } }); assert.equal(await jumpNow(), 10);
    await set({ unit: "kg" }); assert.equal(await jumpNow(), 2.5, "a 10 lb jump must not turn into 10 kg");
    await set({ unit: "lb" }); assert.equal(await jumpNow(), 10);
    await set({ jump: { exercise: inc.exercise, value: null } }); assert.equal(await jumpNow(), 5); ok("custom jump stays with its unit");

    // webhook
    const before = (await (await req("/api/state?tz=America/Detroit")).json()).lastWorkoutAt;
    const newW = { id: "WNEW", title: "CT", routine_id: null, start_time: new Date().toISOString(), exercises: [{ index: 0, title: "Incline Bench Press (Dumbbell)", exercise_template_id: mock.tid["Incline Bench Press (Dumbbell)"], sets: [0, 1, 2].map((j) => ({ index: j, type: "normal", weight_kg: 65 / 2.2046226, reps: 8 })) }] };
    mock.workouts.push(newW);
    const payload = JSON.stringify({ type: "workout.created", workoutId: "WNEW", userId: "user-1" });
    r = await fetch(BASE + "/hevy-webhook", { method: "POST", body: payload, headers: { "hevy-signature": "sha256=" + crypto.createHmac("sha256", "wrong").update(payload).digest("hex") } });
    assert.equal(r.status, 401); ok("webhook with a bad signature rejected");
    const t0 = Date.now();
    r = await fetch(BASE + "/hevy-webhook", { method: "POST", body: payload, headers: { "hevy-signature": "sha256=" + crypto.createHmac("sha256", "sec").update(payload).digest("hex") } });
    assert.equal(r.status, 200); assert(Date.now() - t0 < 1000); ok("webhook accepted in " + (Date.now() - t0) + " ms");
    await sleep(400);
    s = await (await req("/api/state?tz=America/Detroit")).json();
    assert(s.lastWorkoutAt > before, "lastWorkoutAt moved"); assert(s.webhookAt);
    const inc2 = s.tracks.find((t) => t.title === "CT").targets.find((t) => t.exercise.startsWith("Incline"));
    assert.equal(inc2.groups[0].last_weight, 65); assert.deepEqual(inc2.groups[0].last, [8, 8, 8]);
    assert.equal(inc2.groups[0].action, "add_weight"); ok("new workout arrives via webhook, incline 65x8,8,8 -> " + inc2.groups[0].weight + " " + JSON.stringify(inc2.groups[0].target));

    // token refresh (single-use refresh tokens)
    mock.state.expiresIn = 1; const kick = await req("/login"); await req("/api/state"); // no-op, keeps flow simple
    const dbBefore = fs.readFileSync(path.join(dir, "users.json"), "utf8");
    assert(!dbBefore.includes("Bearer") && !/A[0-9a-f]{16}/.test(dbBefore.replace(/[A-Za-z0-9+/=]{40,}/g, "")), "tokens are not stored in plain text"); ok("tokens stored encrypted");
    // force expiry by re-signing in with a 1s token
    r = await req("/login"); const a3 = new URL(r.headers.get("location")); const h3 = await fetch(a3, { redirect: "manual" }); const c3 = new URL(h3.headers.get("location"));
    await req(c3.pathname + c3.search);
    await sleep(2200);
    const logBefore = mock.state.log.filter((x) => x === "POST /api/token").length;
    s = await (await req("/api/state?tz=America/Detroit&refresh=1")).json(); assert(s.tracks);
    const refreshes = mock.state.log.filter((x) => x === "POST /api/token").length - logBefore; assert(refreshes >= 1);
    ok("expired token refreshed (" + refreshes + " refresh call), state still loads");
    await sleep(2200);
    const rs = await Promise.all([req("/api/state?tz=UTC"), req("/api/state?tz=UTC"), req("/api/state?tz=UTC&refresh=1")]);
    assert(rs.every((x) => x.status === 200), "concurrent requests: " + rs.map((x) => x.status)); ok("concurrent requests share one refresh (no double use of the refresh token)");

    // a workout deleted or edited in Hevy changes here too, without a full reread
    {
      const state = async () => (await req("/api/state?tz=UTC&refresh=1")).json();
      const gone = mock.workouts.splice(mock.workouts.findIndex((w) => w.id === "WNEW"), 1)[0];
      const before = await state(); // synced moments ago, so this is a quick sync
      mock.state.events = [{ type: "deleted", id: "WNEW" }];
      mock.state.log.length = 0;
      const after = await state();
      assert(mock.state.log.includes("GET /v1/workouts/events") && !mock.state.log.includes("GET /v1/workouts"), "quick sync");
      assert.equal(after.sessionCount, before.sessionCount - 1); ok("a workout deleted in Hevy disappears");
      mock.state.events = [{ type: "updated", workout: Object.assign({}, gone, { title: "Renamed" }) }];
      assert((await state()).tracks.some((t) => t.title === "Renamed")); ok("an edited workout updates");
      mock.state.events = [];
      mock.workouts.push(gone);
    }

    // disconnect
    r = await req("/disconnect", { method: "POST", headers: { "x-requested-with": "coach" } }); assert.equal(r.status, 200);
    r = await req("/api/state"); assert.equal(r.status, 401); ok("disconnect deletes the user and signs out");
    r = await req("/privacy"); assert.equal(r.status, 200); assert((await r.text()).includes("Deleting your data")); ok("privacy notice serves");

    // tabs follow the folder of the latest routine
    {
      const again = async () => { const l = await req("/login"); const h = await fetch(l.headers.get("location"), { redirect: "manual" }); const c = new URL(h.headers.get("location")); await req(c.pathname + c.search); return (await (await req("/api/state?tz=UTC")).json()).tracks; };
      const shown = (tracks) => tracks.filter((t) => t.inFolder).map((t) => t.title).sort();
      mock.state.expiresIn = 3600;
      mock.workouts.find((w) => w.id === "WNEW").routine_id = "r-ct"; // the routine has since been renamed
      mock.state.routines = [{ id: "r-ct", title: "Chest day", folder_id: 7, exercises: [] }, { id: "r-b", title: "Back", folder_id: 7, exercises: [] }, { id: "r-l", title: "Legs", folder_id: 8, exercises: [] }];
      assert.deepEqual(shown(await again()), ["Back", "Chest day"]); ok("tabs show only the current routine folder");
      const titles = (await (await req("/api/state?tz=UTC")).json()).tracks.map((t) => t.title);
      assert(titles.includes("Chest day")); ok("a workout goes by its routine's current name");
      await req("/disconnect", { method: "POST", headers: { "x-requested-with": "coach" } });
      mock.state.routines = [];
      const all = await again(); assert.equal(shown(all).length, all.length); ok("without folders every workout shows");
      await req("/disconnect", { method: "POST", headers: { "x-requested-with": "coach" } });
    }

    // removed inside Hevy: data goes, but not because of a problem on our side
    const signIn = async () => { const l = await req("/login"); const h = await fetch(l.headers.get("location"), { redirect: "manual" }); const c = new URL(h.headers.get("location")); await req(c.pathname + c.search); };
    const stored = () => !!JSON.parse(fs.readFileSync(path.join(dir, "users.json"), "utf8")).users["user-1"];
    const revoke = () => { mock.state.access = {}; mock.state.refresh = {}; };
    mock.state.expiresIn = 3600; await signIn(); assert(stored());
    mock.state.access = {}; assert.equal((await req("/api/state?tz=UTC")).status, 200); assert(stored()); ok("a stale access token is refreshed, data kept");
    mock.state.tokenError = "invalid_client"; mock.state.access = {}; await sleep(2500); assert(stored()); ok("a wrong client secret deletes nothing");
    mock.state.tokenError = null; await signIn(); revoke(); await sleep(2500);
    assert(!stored()); assert.equal((await req("/api/state")).status, 401); ok("removing the app in Hevy deletes the data, with no page open");
  } catch (e) { failed = true; console.error("\nFAIL:", e.stack || e); }
  proc.kill(); mock.srv.close();
  process.exit(failed ? 1 : 0);
})();
