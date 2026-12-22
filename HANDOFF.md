# Handoff: Progression coach for Hevy

You're taking over a small Node app for the Hevy Labs developer contest (submissions close Jan 16, 2027). Read README.md first, then server.js, lib/coach.js, public/app.js and test/run.js.

## What it does
A read-only companion app. People sign in with Hevy OAuth. The app reads their last 90 days of workouts and shows next-session targets using double progression (stay at a weight, add reps until every set hits the top of the rep range, then add weight and drop to the bottom of the range). It also shows "what changed last time" flags (lifts skipped, cut short, or down 20%+ in reps at the same weight), a recovery check, and weekly hard sets per muscle. It updates itself when a workout is saved, via Hevy's app webhook. It never writes to Hevy.

## State
- Zero-dependency Node 20+ server. `npm test` runs an end-to-end test against a fake Hevy (test/mock-hevy.js). All 20 checks pass.
- It has NOT been run against the real Hevy API yet. The mock was built from assumptions plus Hevy's docs.
- Domain: https://lovely-endurance-production-7ece634c.up.railway.app (a Railway service, not yet connected to this repo).
- The Hevy OAuth app is registered. Redirect URI: `<domain>/oauth/callback`. Webhook URL: `<domain>/hevy-webhook`. Scopes: read-workout, read-routine, read-exercise.
- Env vars on Railway: HEVY_CLIENT_ID, HEVY_CLIENT_SECRET, BASE_URL (the domain, no trailing slash), DATA_DIR=/data (a Railway volume mounted at /data).
- Never commit, print or log the client secret. Never ask for it in chat. The owner sets it in Railway's Variables tab.

## Hevy API facts (from developers.hevy.com docs)
- Authorize: https://hevy.com/oauth/authorize?client_id=...&redirect_uri=...&state=...
- Token exchange and refresh: POST https://hevy.com/api/token, form-encoded, from the server only. Access tokens last 1 hour. Each refresh token works once, so the new one must be saved before the new access token is used.
- API base: https://api.hevyapp.com/v1, with `Authorization: Bearer <token>`.
- Webhook: POST with `Hevy-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed with the client secret>`. Body: {type:"workout.created", workoutId, userId}. Respond 200 within 5 seconds. Anything else is retried 3 times, and repeated failure removes the webhook URL.
- Endpoints in use: /workouts (pageSize max 10), /workouts/{id}, /exercise_templates, /routines.

## First job: get it running for real
1. Connect the repo to the Railway service and deploy. Check /health.
2. Do a real sign-in at the domain with the owner's Hevy account. These assumptions are most likely to be wrong, so check each against the real responses and fix them:
   - the response shape of /exercise_templates (the array is read from `exercise_templates`, with fields id, title, type, primary_muscle_group, secondary_muscle_groups, equipment)
   - the shape of /routines and of rep_range on sets
   - the shape of /workouts/{id}, whether wrapped or bare
   - the pagination keys (page_count)
   - the token response fields (user_id, username, profile_pic, expires_in)
   - Hevy rate limits
3. Save a test workout in Hevy. Confirm the webhook arrives, the signature verifies, and the page shows the new workout and targets within a minute.
4. Check what happens on a failed refresh, a revoked app and a 429.

## Then
- Add what's missing for the contest entry: a clean landing page, 3 good screenshots, a short description. Entry form: developers.hevy.com/labs. It needs a live link, the repo, and 3 screenshots. Judges must be able to use it with their own Hevy account (the app works for up to 10 accounts without review). Read the full rules at https://www.hevyapp.com/labs/rules before building anything else. They haven't been read yet.
- Only one category can be entered per app. Insight fits what it does today. AI and agents would need an AI explanation layer, which is undecided. Ask the owner before building one.
- Keep it read-only and keep the scopes minimal.

## Constraints
- Keep it dependency-free unless there's a strong reason.
- Run `npm test` before every push, and add a test for anything you fix.
- Say plainly what you verified against the real API and what you couldn't.
