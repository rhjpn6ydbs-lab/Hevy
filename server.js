"use strict";
/* Next Rep, a progression coach for Hevy: OAuth sign-in, Hevy sync, webhook, coach API. No dependencies. */
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { makeCoach } = require("./lib/coach.js");

const env = process.env;
const PORT = +env.PORT || 3000;
const BASE_URL = (env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const CLIENT_ID = env.HEVY_CLIENT_ID || "";
const CLIENT_SECRET = env.HEVY_CLIENT_SECRET || "";
const AUTH_URL = env.HEVY_AUTH_URL || "https://hevy.com/oauth/authorize";
const TOKEN_URL = env.HEVY_TOKEN_URL || "https://hevy.com/api/token";
const API = (env.HEVY_API_BASE || "https://api.hevyapp.com/v1").replace(/\/$/, "");
const SECRET = env.SESSION_SECRET || crypto.createHash("sha256").update("session:" + CLIENT_SECRET).digest("hex");
const SECURE = BASE_URL.startsWith("https://");
const WINDOW_DAYS = 90;
const SYNC_VERSION = 2; // raise to make every stored user reread their history once
const DATA_DIR = env.DATA_DIR || path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "users.json");
const KG_TO_LB = 2.2046226218;

/* ---------- tiny storage ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { users: {} };
try { db = JSON.parse(fs.readFileSync(DB_FILE, "utf8")); } catch (e) { /* first run */ }
let saveTimer = null;
function saveNow() {
  clearTimeout(saveTimer);
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
}
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 300); }

/* ---------- crypto helpers ---------- */
const tokKey = crypto.createHash("sha256").update("tok:" + SECRET).digest();
function enc(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", tokKey, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
function dec(s) {
  const b = Buffer.from(s, "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", tokKey, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
}
const hmac = (v) => crypto.createHmac("sha256", SECRET).update(v).digest("hex");
const sign = (v) => v + "." + hmac(v);
function unsign(s) {
  if (!s) return null;
  const i = s.lastIndexOf(".");
  if (i < 1) return null;
  const v = s.slice(0, i), mac = s.slice(i + 1);
  const exp = hmac(v);
  if (mac.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(exp))) return null;
  return v;
}
function cookies(req) {
  const out = {};
  (req.headers.cookie || "").split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function setCookie(res, name, value, maxAge) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (SECURE) parts.push("Secure");
  const prev = res.getHeader("Set-Cookie") || [];
  res.setHeader("Set-Cookie", [].concat(prev, parts.join("; ")));
}

/* ---------- locks ---------- */
const locks = new Map();
function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const p = prev.catch(() => {}).then(fn);
  locks.set(key, p);
  p.finally(() => { if (locks.get(key) === p) locks.delete(key); }).catch(() => {});
  return p;
}
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });

/* ---------- Hevy API ---------- */
// The user removed the connection in Hevy: delete everything we hold for them.
function purge(user) {
  if (db.users[user.id] !== user) return;
  delete db.users[user.id];
  saveNow();
}
async function accessToken(user) {
  return withLock("tok:" + user.id, async () => {
    let t = dec(user.tokens);
    if (Date.now() < t.expires_at - 60000) return t.access_token;
    const r = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
    });
    if (!r.ok) {
      if (r.status === 400 || r.status === 401) {
        const code = String((await r.json().catch(() => ({}))).error || "").slice(0, 40);
        console.error("token refresh rejected", r.status, code);
        // Only invalid_grant means this user's connection is gone. Anything else (say a
        // wrong client secret) is our problem and must not delete anyone's data.
        if (code === "invalid_grant") purge(user); else { user.needsReauth = true; save(); }
        throw httpErr(401, "reauth");
      }
      throw httpErr(502, "token refresh failed (" + r.status + ")");
    }
    const j = await r.json();
    t = { access_token: j.access_token, refresh_token: j.refresh_token || t.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 };
    user.tokens = enc(t);
    saveNow(); // each refresh token works once, so persist before using the new access token
    return t.access_token;
  });
}
async function hevy(user, pathAndQuery) {
  const call = async () => fetch(API + pathAndQuery, { headers: { Authorization: "Bearer " + (await accessToken(user)) } });
  let r = await call();
  if (r.status === 401) { // revoked, or just a stale token: a forced refresh tells which
    user.tokens = enc(Object.assign(dec(user.tokens), { expires_at: 0 }));
    r = await call();
  }
  if (r.status === 429) throw httpErr(429, "Hevy rate limit, try again in a minute");
  if (r.status === 401) { user.needsReauth = true; save(); throw httpErr(401, "reauth"); }
  if (!r.ok) throw httpErr(502, "Hevy API " + r.status);
  return r.json();
}
const firstArray = (j, key) => (Array.isArray(j[key]) ? j[key] : Object.values(j).find(Array.isArray) || []);

function compact(w) {
  return {
    id: w.id, title: w.title || "Workout", start: w.start_time, routine: w.routine_id || null,
    ex: (w.exercises || []).map((e) => ({
      t: e.exercise_template_id, n: e.title,
      s: (e.sets || []).filter((s) => s.reps > 0 && s.weight_kg > 0).map((s) => [s.type === "warmup" ? "w" : "n", s.weight_kg, s.reps]),
    })).filter((e) => e.s.length),
  };
}

async function syncUser(user, { full = false } = {}) {
  return withLock("sync:" + user.id, async () => {
    const now = Date.now();
    // exercise templates (muscle groups, equipment, type)
    if (!user.templates || now - (user.templatesAt || 0) > 24 * 3600e3) {
      const tpl = {};
      for (let page = 1; page <= 20; page++) {
        const j = await hevy(user, `/exercise_templates?page=${page}&pageSize=100`);
        firstArray(j, "exercise_templates").forEach((t) => {
          tpl[t.id] = { title: t.title, type: t.type, eq: t.equipment, p: t.primary_muscle_group, s: t.secondary_muscle_groups || [] };
        });
        if (page >= (j.page_count || 1)) break;
      }
      user.templates = tpl; user.templatesAt = now;
    }
    // routines (rep ranges and which folder each is in)
    if (full || !user.routineRanges || !user.routines || now - (user.routinesAt || 0) > 6 * 3600e3) {
      const rr = {}, list = [];
      for (let page = 1; page <= 10; page++) {
        const j = await hevy(user, `/routines?page=${page}&pageSize=10`);
        firstArray(j, "routines").forEach((r) => {
          list.push({ id: r.id, title: r.title, folder: r.folder_id == null ? null : r.folder_id });
          (r.exercises || []).forEach((e) => {
            const rs = (e.sets || []).map((s) => s.rep_range).filter((x) => x && x.start > 0 && x.end > 0);
            if (rs.length && rs.every((x) => x.start === rs[0].start && x.end === rs[0].end)) {
              rr[`${r.title}|${e.exercise_template_id}`] = [rs[0].start, rs[0].end];
            }
          });
        });
        if (page >= (j.page_count || 1)) break;
      }
      user.routineRanges = rr; user.routines = list; user.routinesAt = now;
    }
    // workouts
    const cutoff = now - WINDOW_DAYS * 86400e3;
    const haveAll = user.workouts && Object.keys(user.workouts).length > 0;
    const stale = now - (user.fullSyncAt || 0) > 24 * 3600e3;
    // Between full syncs, ask what changed: new and edited workouts, and deleted ones.
    let doFull = full || !haveAll || stale || user.syncVersion !== SYNC_VERSION;
    if (!doFull) {
      const since = new Date((user.syncedAt || 0) - 5 * 60e3).toISOString(); // overlap covers clock drift
      const events = [];
      for (let page = 1; ; page++) {
        const j = await hevy(user, `/workouts/events?page=${page}&pageSize=10&since=${encodeURIComponent(since)}`);
        const list = firstArray(j, "events");
        events.push(...list);
        if (!list.length || page >= (j.page_count || 1)) break;
        if (page >= 5) { doFull = true; break; } // too much changed: just reread everything
      }
      if (!doFull) events.reverse().forEach((e) => { // newest first, so apply oldest first
        if (e.type === "deleted") delete user.workouts[e.id];
        else if (e.workout) user.workouts[e.workout.id] = compact(e.workout);
      });
    }
    if (doFull) {
      const got = {};
      for (let page = 1; page <= 40; page++) {
        const j = await hevy(user, `/workouts?page=${page}&pageSize=10`);
        const list = firstArray(j, "workouts");
        let oldest = Infinity;
        list.forEach((w) => {
          const ts = Date.parse(w.start_time);
          oldest = Math.min(oldest, ts);
          if (ts >= cutoff) got[w.id] = compact(w);
        });
        if (!list.length || page >= (j.page_count || 1) || oldest < cutoff) break;
      }
      user.workouts = got; user.fullSyncAt = now; user.syncVersion = SYNC_VERSION;
    }
    // forget anything that has aged out of the window
    Object.keys(user.workouts).forEach((id) => { if (Date.parse(user.workouts[id].start) < cutoff) delete user.workouts[id]; });
    user.syncedAt = now;
    const latest = Object.values(user.workouts).reduce((m, w) => Math.max(m, Date.parse(w.start)), 0);
    user.lastWorkoutAt = latest || null;
    save();
  });
}

async function checkConnections() {
  for (const user of Object.values(db.users)) {
    const cutoff = Date.now() - WINDOW_DAYS * 86400e3;
    Object.entries(user.workouts || {}).forEach(([id, w]) => { if (Date.parse(w.start) < cutoff) delete user.workouts[id]; });
    try { await hevy(user, "/workouts?page=1&pageSize=1"); }
    catch (e) { if (e.status !== 401) console.error("connection check failed:", e.message); }
  }
  save();
}

/* ---------- coach glue ---------- */
const TARGETS = {
  chest: [10, 20], lats: [10, 20], upper_back: [8, 18], shoulders: [8, 20], traps: [4, 12],
  biceps: [8, 16], triceps: [8, 16], quadriceps: [10, 18], hamstrings: [8, 16], glutes: [0, 16],
  calves: [8, 16], abdominals: [6, 16], forearms: [0, 10], lower_back: [0, 10],
};
const nice = (m) => m.replace(/_/g, " ");
const DEFAULT_RANGE = [8, 12];
const validTz = (tz) => { try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return tz; } catch (e) { return "UTC"; } };

function buildState(user, unit, tz) {
  const settings = user.settings || {};
  const over = settings.ranges || {}, jumpOver = settings.jumps || {};
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const conv = (kg) => Math.round((unit === "kg" ? kg : kg * KG_TO_LB) * 2) / 2;
  const tpls = user.templates || {};
  const byTitle = {}, tidByTitle = {};
  Object.entries(tpls).forEach(([id, t]) => { byTitle[t.title] = t; tidByTitle[t.title] = id; });

  const ws = Object.values(user.workouts || {}).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const sessions = [];
  // A workout goes by its routine's current name, so renaming a routine keeps its history together.
  const routines = user.routines || [];
  const nameNow = new Map(routines.map((r) => [r.id, r.title]));
  ws.forEach((w) => {
    const lifts = {};
    w.ex.forEach((e) => {
      const tp = tpls[e.t];
      if (tp && tp.type && tp.type !== "weight_reps") return;
      if (!tidByTitle[e.n]) tidByTitle[e.n] = e.t;
      const sets = e.s.filter((s) => s[0] !== "w").map((s) => [conv(s[1]), s[2]]);
      if (sets.length) lifts[e.n] = (lifts[e.n] || []).concat(sets);
    });
    if (Object.keys(lifts).length) sessions.push({ date: fmt.format(new Date(w.start)), title: nameNow.get(w.routine) || w.title, routine: w.routine, lifts });
  });
  if (!sessions.length) return { empty: true, unit };

  const rangeFor = (track, ex) => {
    if (over[track + "|" + ex]) return over[track + "|" + ex];
    const tid = tidByTitle[ex];
    return (tid && (user.routineRanges || {})[`${track}|${tid}`]) || DEFAULT_RANGE;
  };
  const jumpFor = (ex) => {
    if (jumpOver[unit + "|" + ex] > 0) return jumpOver[unit + "|" + ex];
    const eq = (byTitle[ex] && byTitle[ex].eq) || "";
    const base = eq === "machine" || eq === "plate" ? 10 : 5;
    return unit === "kg" ? base / 2 : base;
  };
  const musclesFor = (ex) => {
    const t = byTitle[ex];
    return t ? [t.p ? [t.p] : [], t.s || []] : [[], []];
  };
  const coach = makeCoach({ rangeFor, jumpFor, musclesFor, targets: TARGETS, unit });

  // "Current folder" = the folder of the routine behind the latest lifting workout.
  // Workouts are matched to routines by id, falling back to the name.
  const routinesFor = (s) => {
    const byId = routines.filter((r) => r.id === s.routine);
    return byId.length ? byId : routines.filter((r) => r.title === s.title);
  };
  const newest = routinesFor(sessions[sessions.length - 1]).find((r) => r.folder !== null);
  const inFolder = (s) => !newest || routinesFor(s).some((r) => r.folder === newest.folder);

  const lastIdx = {};
  sessions.forEach((s, i) => { lastIdx[s.title] = i; });
  const tracks = Object.keys(lastIdx).sort((a, b) => lastIdx[a] - lastIdx[b]).map((title) => ({
    title, lastDate: sessions[lastIdx[title]].date, first: sessions.filter((s) => s.title === title).length === 1, inFolder: inFolder(sessions[lastIdx[title]]),
    targets: coach.nextTargets(sessions, title).map((t) => Object.assign(t, { jump: jumpFor(t.exercise) })),
    flags: coach.sessionFlags(sessions, lastIdx[title]),
  }));
  const latest = sessions[sessions.length - 1];
  const readiness = coach.readiness(sessions);
  const daysSince = Math.round((Date.parse(fmt.format(new Date())) - Date.parse(latest.date)) / 86400e3);
  Object.assign(readiness, coach.restAdvice(readiness.call, daysSince));
  if (daysSince >= 2) { // a full day off ends the streak, so don't keep warning about it
    readiness.streak = 0;
    readiness.reasons = readiness.reasons.filter((r) => !r.includes("lifting days"));
  }
  const trend = coach.weeklyTrend(sessions, latest.date);
  const month = coach.monthTrend(sessions, latest.date);
  return {
    unit, sessionCount: sessions.length, latest: { title: latest.title, date: latest.date },
    readiness,
    tracks,
    volume: coach.volumeReport(sessions, latest.date).map((r) => [nice(r[0]), ...r.slice(1), trend[r[0]], month.muscles[r[0]]]),
    monthDates: month.dates, monthDays: month.days,
    volumeEnd: latest.date,
    windowDays: WINDOW_DAYS,
  };
}

/* ---------- http plumbing ---------- */
function body(req, limit = 200000) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on("data", (c) => { n += c.length; if (n > limit) { reject(httpErr(413, "too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
const json = (res, status, obj) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
const redirect = (res, to) => { res.writeHead(302, { location: to }); res.end(); };
const PAGE = fs.readFileSync(path.join(__dirname, "public", "index.html")).toString().replace(/__BASE__/g, BASE_URL);
const PNG = Object.fromEntries(["/apple-touch-icon.png", "/og.png"].map((f) => [f, fs.readFileSync(path.join(__dirname, "public", f.slice(1)))]));
const PRIVACY = fs.readFileSync(path.join(__dirname, "public", "privacy.html"));
const ICON = fs.readFileSync(path.join(__dirname, "public", "favicon.svg"));
const FONT = fs.readFileSync(path.join(__dirname, "public", "space-grotesk.woff2"));
const APPJS = fs.readFileSync(path.join(__dirname, "public", "app.js"));
const SEC_HEADERS = {
  "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
  "x-content-type-options": "nosniff", "referrer-policy": "same-origin",
  "content-security-policy": "default-src 'self'; img-src 'self' https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
};
function currentUser(req) {
  const id = unsign(cookies(req).sid);
  return id && db.users[id] ? db.users[id] : null;
}
const needHeader = (req) => req.headers["x-requested-with"] === "coach";

async function handleWebhook(req, res) {
  const raw = await body(req);
  const got = String(req.headers["hevy-signature"] || "");
  const want = "sha256=" + crypto.createHmac("sha256", CLIENT_SECRET).update(raw).digest("hex");
  if (!CLIENT_SECRET || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    console.log("webhook rejected: bad or missing signature");
    res.writeHead(401); return res.end("bad signature");
  }
  res.writeHead(200); res.end("ok"); // answer inside Hevy's 5 second window, work afterwards
  let evt; try { evt = JSON.parse(raw.toString("utf8")); } catch (e) { return; }
  if (evt.type !== "workout.created" || !evt.workoutId) return console.log("webhook ignored: not a new workout");
  const user = db.users[evt.userId];
  if (!user) return console.log("webhook ignored: that user isn't connected here");
  withLock("sync:" + user.id, async () => {
    const j = await hevy(user, "/workouts/" + encodeURIComponent(evt.workoutId));
    const w = j.workout || j;
    user.workouts = user.workouts || {};
    user.workouts[w.id || evt.workoutId] = compact(Object.assign({ id: evt.workoutId }, w));
    user.lastWorkoutAt = Math.max(user.lastWorkoutAt || 0, Date.parse(w.start_time) || Date.now());
    user.webhookAt = Date.now();
    save();
    console.log("webhook: new workout synced");
  }).catch((e) => console.error("webhook sync failed:", e.message));
}

async function route(req, res) {
  const url = new URL(req.url, BASE_URL);
  const p = url.pathname;

  if (p === "/health") return json(res, 200, { ok: true });
  if (p === "/hevy-webhook" && req.method === "POST") return handleWebhook(req, res);

  if (p === "/app.js" && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
    return res.end(APPJS);
  }
  if (p === "/" && req.method === "GET") { res.writeHead(200, SEC_HEADERS); return res.end(PAGE); }

  if (p === "/space-grotesk.woff2" && req.method === "GET") { res.writeHead(200, { "content-type": "font/woff2", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" }); return res.end(FONT); }
  if (Object.hasOwn(PNG, p) && req.method === "GET") { res.writeHead(200, { "content-type": "image/png", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" }); return res.end(PNG[p]); }
  if (p === "/favicon.svg" && req.method === "GET") { res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" }); return res.end(ICON); }
  if (p === "/privacy" && req.method === "GET") { res.writeHead(200, SEC_HEADERS); return res.end(PRIVACY); }

  if (p === "/login" && req.method === "GET") {
    if (!CLIENT_ID) { res.writeHead(500); return res.end("HEVY_CLIENT_ID is not set"); }
    const state = crypto.randomBytes(16).toString("hex");
    setCookie(res, "st", sign(state), 600);
    const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: BASE_URL + "/oauth/callback", state });
    return redirect(res, AUTH_URL + "?" + q);
  }

  if (p === "/oauth/callback" && req.method === "GET") {
    const st = unsign(cookies(req).st);
    setCookie(res, "st", "", 0);
    if (url.searchParams.get("error")) return redirect(res, "/?msg=declined");
    const code = url.searchParams.get("code");
    if (!st || st !== url.searchParams.get("state") || !code) return redirect(res, "/?msg=state");
    const r = await fetch(TOKEN_URL, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
    });
    if (!r.ok) { console.error("token exchange failed", r.status); return redirect(res, "/?msg=token"); }
    const j = await r.json();
    const prev = db.users[j.user_id] || {};
    const user = Object.assign(prev, {
      id: j.user_id, username: j.username, pic: j.profile_pic || null, needsReauth: false,
      tokens: enc({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 }),
      settings: prev.settings || { unit: "lb", ranges: {}, jumps: {} },
    });
    db.users[user.id] = user;
    saveNow();
    setCookie(res, "sid", sign(user.id), 30 * 86400);
    return redirect(res, "/");
  }

  if (p === "/api/state" && req.method === "GET") {
    const user = currentUser(req);
    if (!user || user.needsReauth) return json(res, 401, { error: "auth" });
    const tz = validTz(url.searchParams.get("tz") || "UTC");
    const unit = (user.settings && user.settings.unit) === "kg" ? "kg" : "lb";
    const age = Date.now() - (user.syncedAt || 0);
    if (!user.workouts || user.syncVersion !== SYNC_VERSION || age > 120000 || url.searchParams.get("refresh") === "1") {
      try { await syncUser(user, { full: url.searchParams.get("refresh") === "1" && age > 30000 }); }
      catch (e) { if (e.status === 401 || !user.workouts) throw e; console.error("sync failed:", e.message); }
    }
    const st = buildState(user, unit, tz);
    return json(res, 200, Object.assign(st, {
      user: { username: user.username, pic: user.pic },
      syncedAt: user.syncedAt, lastWorkoutAt: user.lastWorkoutAt, webhookAt: user.webhookAt || null,
    }));
  }

  if (p === "/api/settings" && req.method === "POST") {
    const user = currentUser(req);
    if (!user) return json(res, 401, { error: "auth" });
    if (!needHeader(req)) return json(res, 403, { error: "bad request" });
    let b; try { b = JSON.parse((await body(req)).toString("utf8")); } catch (e) { return json(res, 400, { error: "bad json" }); }
    const s = user.settings = user.settings || { unit: "lb", ranges: {}, jumps: {} };
    if (b.unit === "lb" || b.unit === "kg") s.unit = b.unit;
    if (b.range) {
      const { track, exercise, lo, hi } = b.range;
      const key = track + "|" + exercise;
      if (lo === null) delete s.ranges[key];
      else if (Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && hi >= lo && hi <= 60) s.ranges[key] = [lo, hi];
      else return json(res, 400, { error: "range must be whole numbers, low <= high" });
    }
    if (b.jump) {
      const { exercise, value } = b.jump;
      const key = (s.unit === "kg" ? "kg" : "lb") + "|" + exercise; // 5 lb and 5 kg are different jumps
      if (value === null) delete s.jumps[key];
      else if (typeof value === "number" && value > 0 && value <= 100) s.jumps[key] = value;
      else return json(res, 400, { error: "jump must be a positive number" });
    }
    save();
    return json(res, 200, { ok: true });
  }

  if ((p === "/logout" || p === "/disconnect") && req.method === "POST") {
    if (!needHeader(req)) return json(res, 403, { error: "bad request" });
    const user = currentUser(req);
    if (p === "/disconnect" && user) { delete db.users[user.id]; saveNow(); }
    setCookie(res, "sid", "", 0);
    return json(res, 200, { ok: true });
  }

  res.writeHead(404, { "content-type": "text/plain" }); res.end("not found");
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    console.error(req.method, req.url.split("?")[0], e.message);
    if (res.headersSent) return res.end();
    const status = e.status || 500;
    if (req.url.startsWith("/api/")) return json(res, status, { error: status === 401 ? "auth" : e.message });
    res.writeHead(status, { "content-type": "text/plain" }); res.end("Something went wrong.");
  });
});
if (require.main === module) {
  server.listen(PORT, () => console.log(`coach listening on ${PORT} (${BASE_URL})`));
  const every = +env.CONNECTION_CHECK_MS || 3600e3;
  setTimeout(checkConnections, Math.min(every, 30000)); // redeploys reset the timer, so check soon after start
  setInterval(checkConnections, every);
}
module.exports = { server, buildState };
