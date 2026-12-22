# Progression coach for Hevy

Read-only companion app for [Hevy](https://www.hevyapp.com). It reads your recent workouts and tells you what to lift next time.

- **Next-session targets** per workout, using double progression: stay at a weight and add reps until every set reaches the top of the rep range, then add weight and drop back to the bottom of the range.
- **"What changed last time"**: lifts that were skipped, cut short, or dropped 20%+ in reps at the same weight.
- **Recovery check and rest days**: watches consecutive lifting days plus those flags, and suggests a rest day when they add up. Once you've had a full day off, it says you're fine to train.
- **Weekly hard sets per muscle** against typical ranges (warm-ups removed, secondary muscles count half), with an 8-week trend line for each.
- **Updates itself** when you save a workout, via Hevy's app webhook.

It never writes to Hevy. Scopes requested: `read-workout`, `read-routine`, `read-exercise`.

## How it works

| Piece | What it does |
|---|---|
| `server.js` | OAuth sign-in (`/login`, `/oauth/callback`), token refresh (refresh tokens are single use, so they're saved before use), Hevy sync, webhook (`/hevy-webhook`, HMAC-checked), JSON API |
| `lib/coach.js` | The progression engine: pure functions, no network |
| `public/` | The page |
| `test/` | A fake Hevy plus an end-to-end test (`npm test`) |

The workout tabs follow the routine folder of your latest workout, with a button to show the rest. Rep ranges come from your routine's rep range when it has a low and high (otherwise 8-12). Click a range or jump size in the table to change it. Jump size defaults to 5 lb (2.5 kg) for free weights and 10 lb (5 kg) for machines.

Only the last 90 days of workouts are kept. Weights are converted from Hevy's kg and shown in lb or kg. Exercises that aren't weight and reps (cardio, bodyweight only) are ignored.

## Run it

Needs Node 20+. No dependencies.

```
HEVY_CLIENT_ID=...  HEVY_CLIENT_SECRET=...  BASE_URL=https://your-domain  node server.js
```

| Variable | Purpose |
|---|---|
| `HEVY_CLIENT_ID`, `HEVY_CLIENT_SECRET` | From your OAuth app at developers.hevy.com/apps |
| `BASE_URL` | Public URL of this server, no trailing slash. In the Hevy app, set the redirect URI to `BASE_URL/oauth/callback` and the webhook URL to `BASE_URL/hevy-webhook` |
| `DATA_DIR` | Where `users.json` lives. Mount a volume here so sign-ins survive redeploys (default `./data`) |
| `SESSION_SECRET` | Optional. Signs cookies and encrypts stored tokens. Derived from the client secret if unset |
| `PORT` | Set by most hosts |

If someone removes the app inside Hevy, an hourly check notices and deletes their data. The privacy notice is at `/privacy`.

Tokens are encrypted at rest (AES-256-GCM). "Disconnect" on the page deletes everything stored for that user.

## Test

```
npm test
```
