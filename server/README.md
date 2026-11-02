# BUDAT alert server

Polls NDBC every minute (conditional requests, so unchanged files cost ~nothing),
evaluates each device's buoy alerts, and sends an APNs push as soon as a new
reading crosses a threshold. Works with the app closed or the phone locked.

## One-time setup

1. **APNs key** — developer.apple.com → Certificates, Identifiers & Profiles → Keys → +.
   Enable *Apple Push Notifications service (APNs)*, download the `.p8`, note the Key ID.
   (Team ID `9J2TM957MM` and topic `com.budat.app` are defaults.)
2. **Deploy** — from `server/`: `npx vercel` (link a new project), then add
   Upstash Redis from the Vercel Marketplace (Storage tab) so `KV_REST_API_URL`/`KV_REST_API_TOKEN` exist.
3. **Env vars** (Vercel project settings):
   - `APNS_KEY_ID` — the Key ID
   - `APNS_KEY` — full contents of the `.p8` (newlines may be written as `\n`)
   - `CRON_SECRET` — any random string (Vercel sends it to the cron route)
   - `REGISTER_SECRET` — any random string; the app sends it as `x-budat-key`
4. `npx vercel --prod`.
5. **App** — create `.env` in the app root:
   ```
   EXPO_PUBLIC_ALERT_SERVER_URL=https://<your-project>.vercel.app
   EXPO_PUBLIC_ALERT_SERVER_KEY=<REGISTER_SECRET>
   ```
   then rebuild the app (for EAS builds, add the same two vars as EAS env vars).

Vercel Hobby only allows daily crons, so there is no cron in `vercel.json`. A free
service such as cron-job.org calls `GET /api/cron` every minute with the header
`Authorization: Bearer <CRON_SECRET>`. On Vercel Pro you can instead add
`"crons": [{ "path": "/api/cron", "schedule": "* * * * *" }]` to `vercel.json`.

Check it: `curl -H "Authorization: Bearer <CRON_SECRET>" https://<project>.vercel.app/api/cron`
returns `{devices, stations, updated, sent}`.
