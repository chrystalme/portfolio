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

## Deploy (one time)

Requires a free Cloudflare account and Wrangler. Note: local `node` on this Mac is currently
broken (missing libllhttp), `bun` works: run the commands with `bunx wrangler ...`.

```bash
cd analytics/worker
bunx wrangler login
bunx wrangler d1 create portfolio-analytics     # copy database_id into wrangler.toml
bunx wrangler d1 execute portfolio-analytics --remote --file=./schema.sql
bunx wrangler secret put STATS_KEY             # the key you type on visitors.html
bunx wrangler secret put VISITOR_SALT          # random string: openssl rand -hex 32
bunx wrangler deploy                           # prints https://portfolio-analytics.<sub>.workers.dev
```

Then set that URL in `js/analytics-config.js` (`endpoint`) and redeploy the site.

CORS origins live in `wrangler.toml` under `ALLOWED_ORIGINS`; the current site is
`https://maliezechrys.netlify.app` (plus localhost for testing).

## Local development

```bash
cd analytics/worker
bunx wrangler d1 execute portfolio-analytics --local --file=./schema.sql
echo 'STATS_KEY="dev-key"' > .dev.vars
echo 'VISITOR_SALT="dev-salt"' >> .dev.vars
bunx wrangler dev --port 8787
```

`js/analytics-config.js` can temporarily point to `http://127.0.0.1:8787`.

## API

- `POST /api/track` — body `{ "path": "/", "referrer": "https://example.com" }`, returns 204.
- `GET /api/stats?days=30` — header `Authorization: Bearer <STATS_KEY>`, returns aggregates
  (totals, daily, top paths/referrers, countries, browsers, OS, devices, recent visits).
- `GET /api/health` — returns `{ "ok": true }`.
