# Portfolio visitor analytics

Cookie-free visitor tracking for the portfolio, backed by a Cloudflare Worker + D1.

- `worker/` — Cloudflare Worker source, D1 schema and `wrangler.toml`
- `../js/tracker.js` — 1 KB beacon loaded on `index.html` (sends path + external referrer)
- `../js/analytics-config.js` — worker endpoint shared by the tracker and the hidden dashboard
- `../visitors.html` — unlisted, `noindex`, key-protected dashboard

## What is recorded

Per page view: timestamp, day (UTC), path, external referrer host, country (from Cloudflare's
edge, no geo lookup), device type, browser, OS, and a daily-salted SHA-256 visitor hash.

Not recorded: raw IP, cookies, local storage, full user agent string. The visitor hash rotates
daily (`SHA-256(VISITOR_SALT | day | IP | UA)`), so the same device counts once per day and
cannot be tracked across days. Bots and privacy signals (Global Privacy Control / Do Not
Track) are skipped.

## Live deployment

- Worker: `https://portfolio-analytics.maliezechrys.workers.dev`
- Account: `afam.ifeanyi@gmail.com` (`6b91e526b7d811fac1413e93c7f3d3a8`), subdomain `maliezechrys`
- D1: `portfolio-analytics` (`44c72487-4548-4202-814a-d96b011a3110`), schema applied
- Secrets `STATS_KEY` and `VISITOR_SALT` are set on the Worker; the dashboard key is the
  `STATS_KEY` value (not stored in this repo — rotate with `wrangler secret put STATS_KEY`)
- CORS allows `https://maliezechrys.netlify.app` plus localhost for testing

## Redeploy

```bash
cd analytics/worker
npx wrangler deploy
```

`wrangler.toml` already carries the database id. To re-apply the schema to a fresh database:
`npx wrangler d1 execute portfolio-analytics --remote --file=./schema.sql`.

CORS origins live in `analytics/worker/wrangler.toml` under `ALLOWED_ORIGINS` (or on the
Worker's plain-text bindings); update the site URL there if the domain changes.

## Local development

```bash
cd analytics/worker
npx wrangler d1 execute portfolio-analytics --local --file=./schema.sql
printf 'STATS_KEY="dev-key"\nVISITOR_SALT="dev-salt"\n' > .dev.vars
npx wrangler dev --port 8787
```

`js/analytics-config.js` can temporarily point to `http://127.0.0.1:8787`.

## API

- `POST /api/track` — body `{ "path": "/", "referrer": "https://example.com" }`, returns 204.
- `GET /api/stats?days=30` — header `Authorization: Bearer <STATS_KEY>`, returns aggregates
  (totals, daily, top paths/referrers, countries, browsers, OS, devices, recent visits).
- `GET /api/health` — returns `{ "ok": true }`.
