"use strict";
/* Minimal fake Hevy (OAuth + API) built from the sample sessions, for local tests. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const sessions = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "sessions.json"), "utf8"));
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "config.json"), "utf8"));
const LB = 2.2046226218;
const HEVY_MUSCLE = { "front delts": "shoulders", "side delts": "shoulders", "rear delts": "shoulders", quads: "quadriceps", abs: "abdominals", "upper back": "upper_back" };
const hm = (m) => HEVY_MUSCLE[m] || m;

const templates = {}; const tid = {};
let n = 0;
Object.entries(cfg.muscles).forEach(([title, [p, s]]) => {
  const id = "T" + String(++n).padStart(4, "0"); tid[title] = id;
  templates[id] = { id, title, type: "weight_reps", primary_muscle_group: hm(p[0]), secondary_muscle_groups: [...new Set(s.map(hm))].filter((x) => x !== hm(p[0])), equipment: /Machine/.test(title) ? "machine" : /Dumbbell/.test(title) ? "dumbbell" : "barbell", is_custom: false };
});
Object.values(sessions).forEach((s) => Object.keys(s.lifts).forEach((t) => { if (!tid[t]) { const id = "T" + String(++n).padStart(4, "0"); tid[t] = id; templates[id] = { id, title: t, type: "weight_reps", primary_muscle_group: "other", secondary_muscle_groups: [], equipment: "other", is_custom: false }; } }));
templates.CARDIO = { id: "CARDIO", title: "Treadmill", type: "distance_duration", primary_muscle_group: "cardio", secondary_muscle_groups: [], equipment: "none" };

const workouts = [];
const mk = (s, i, shiftDays) => {
  const day = new Date(s.date + "T11:00:00Z"); day.setUTCDate(day.getUTCDate() + shiftDays);
  return {
    id: "W" + String(i).padStart(4, "0"), title: s.title, routine_id: null, start_time: day.toISOString(), end_time: day.toISOString(),
    exercises: Object.entries(s.lifts).map(([t, sets], k) => ({
      index: k, title: t, exercise_template_id: tid[t],
      sets: sets.map((x, j) => ({ index: j, type: "normal", weight_kg: x[0] / LB, reps: x[1], distance_meters: null, duration_seconds: null })),
    })).concat([{ index: 99, title: "Treadmill", exercise_template_id: "CARDIO", sets: [{ index: 0, type: "normal", weight_kg: null, reps: null, distance_meters: 1100, duration_seconds: 1200 }] }]),
  };
};
// shift so the newest sample session is "yesterday": keeps everything inside the 90 day window
const newest = sessions.reduce((m, s) => (s.date > m ? s.date : m), "");
const shift = Math.round((Date.now() - Date.parse(newest + "T11:00:00Z")) / 86400e3) - 1;
sessions.forEach((s, i) => workouts.push(mk(s, i + 1, shift)));
workouts.push({ id: "WRUN", title: "Dodge Park", routine_id: null, start_time: new Date(Date.now() - 86400e3).toISOString(), exercises: [{ index: 0, title: "Run", exercise_template_id: "CARDIO", sets: [{ index: 0, type: "normal", weight_kg: null, reps: null, distance_meters: 3000, duration_seconds: 1200 }] }] });

const state = { codes: {}, refresh: {}, access: {}, expiresIn: 3600, log: [], newestId: 0 };
function start(port) {
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    const send = (c, o) => { res.writeHead(c, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    state.log.push(req.method + " " + u.pathname);
    if (u.pathname === "/oauth/authorize") {
      const code = crypto.randomBytes(8).toString("hex"); state.codes[code] = true;
      res.writeHead(302, { location: u.searchParams.get("redirect_uri") + "?code=" + code + "&state=" + u.searchParams.get("state") }); return res.end();
    }
    if (u.pathname === "/api/token" && req.method === "POST") {
      const chunks = []; for await (const c of req) chunks.push(c);
      const f = new URLSearchParams(Buffer.concat(chunks).toString());
      if (state.tokenError) return send(401, { error: state.tokenError });
      if (f.get("client_id") !== "cid" || f.get("client_secret") !== "sec") return send(401, { error: "invalid_client" });
      if (f.get("grant_type") === "authorization_code") { if (!state.codes[f.get("code")]) return send(400, { error: "invalid_grant" }); delete state.codes[f.get("code")]; }
      else if (f.get("grant_type") === "refresh_token") { if (!state.refresh[f.get("refresh_token")]) return send(400, { error: "invalid_grant" }); delete state.refresh[f.get("refresh_token")]; }
      const access = "A" + crypto.randomBytes(8).toString("hex"), refresh = "R" + crypto.randomBytes(8).toString("hex");
      state.access[access] = true; state.refresh[refresh] = true;
      return send(200, { access_token: access, token_type: "Bearer", expires_in: state.expiresIn, refresh_token: refresh, user_id: "user-1", username: "test_lifter", profile_pic: null });
    }
    if (u.pathname.startsWith("/v1/")) {
      const tok = (req.headers.authorization || "").replace("Bearer ", "");
      if (!state.access[tok]) return send(401, { error: "bad token" });
      const page = +u.searchParams.get("page") || 1, size = +u.searchParams.get("pageSize") || 10;
      if (u.pathname === "/v1/exercise_templates") { const all = Object.values(templates); return send(200, { page, page_count: Math.ceil(all.length / size), exercise_templates: all.slice((page - 1) * size, page * size) }); }
      if (u.pathname === "/v1/routines") return send(200, { page: 1, page_count: 1, routines: state.routines || [] });
      if (u.pathname === "/v1/workouts/events") return send(200, { page: 1, page_count: 1, events: state.events || [] });
      if (u.pathname === "/v1/workouts") {
        const sorted = workouts.slice().sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time));
        return send(200, { page, page_count: Math.ceil(sorted.length / Math.min(size, 10)), workouts: sorted.slice((page - 1) * Math.min(size, 10), page * Math.min(size, 10)) });
      }
      const m = u.pathname.match(/^\/v1\/workouts\/(.+)$/);
      if (m) { const w = workouts.find((x) => x.id === m[1]); return w ? send(200, w) : send(404, { error: "nf" }); }
    }
    send(404, { error: "nf" });
  });
  return new Promise((r) => srv.listen(port, () => r({ srv, state, workouts, tid })));
}
module.exports = { start };
