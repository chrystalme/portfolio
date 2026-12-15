// Portfolio visitor analytics - Cloudflare Worker + D1
// Endpoints:
//   POST /api/track  -> record one page view (no cookies, no raw IP stored)
//   GET  /api/stats  -> aggregated stats (requires Authorization: Bearer <STATS_KEY>)
//   GET  /api/health -> liveness probe

const BOT_RE =
  /bot|crawler|spider|crawling|slurp|bingpreview|facebookexternalhit|embedly|quora link preview|whatsapp|telegrambot|discordbot|headlesschrome|lighthouse|pagespeed|curl\/|wget|python-requests|go-http-client|node-fetch|axios/i;

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({ ok: true }, 200, cors);
      }
      if (url.pathname === "/api/track" && request.method === "POST") {
        return await track(request, env, cors);
      }
      if (url.pathname === "/api/stats" && request.method === "GET") {
        return await stats(request, env, url, cors);
      }
      return json({ error: "Not found" }, 404, cors);
    } catch (err) {
      console.error("analytics error:", err && err.message ? err.message : err);
      return json({ error: "Server error" }, 500, cors);
    }
  },
};

function corsHeaders(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const headers = {
    ...SECURITY_HEADERS,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowed.includes("*")) {
    headers["Access-Control-Allow-Origin"] = "*";
  } else if (origin && allowed.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function json(data, status, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

async function track(request, env, cors) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400, cors);
  }
  if (!body || typeof body !== "object") {
    return json({ error: "Invalid payload" }, 400, cors);
  }

  const ua = (request.headers.get("User-Agent") || "").slice(0, 500);
  if (!ua || BOT_RE.test(ua)) {
    return new Response(null, { status: 204, headers: cors });
  }

  const ts = Math.floor(Date.now() / 1000);
  const day = new Date(ts * 1000).toISOString().slice(0, 10);
  const path = normalizePath(body.path);
  const referrer = sanitizeReferrer(body.referrer, request.headers.get("Origin"));
  const country = (request.cf && request.cf.country) || "";
  const device = parseDevice(ua);
  const browser = parseBrowser(ua);
  const os = parseOS(ua);

  const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
  const salt = env.VISITOR_SALT || "portfolio-dev-salt";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${salt}|${day}|${ip}|${ua}`)
  );
  const visitorHash = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);

  await env.DB.prepare(
    "INSERT INTO visits (ts, day, path, referrer, country, device, browser, os, visitor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(ts, day, path, referrer, country, device, browser, os, visitorHash)
    .run();

  return new Response(null, { status: 204, headers: cors });
}

async function stats(request, env, url, cors) {
  const auth = request.headers.get("Authorization") || "";
  const expected = env.STATS_KEY || "";
  if (!expected || !(await safeEqual(auth, `Bearer ${expected}`))) {
    return json({ error: "Unauthorized" }, 401, cors);
  }

  const days = clampInt(url.searchParams.get("days"), 7, 365, 30);
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const from = new Date(now.getTime() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const db = env.DB;

  const [totals, allTime, todayRow, daily, topPaths, referrers, countries, browsers, oses, devices, recent] =
    await Promise.all([
      db
        .prepare("SELECT COUNT(*) AS views, COUNT(DISTINCT visitor_hash) AS uniques FROM visits WHERE day >= ?")
        .bind(from)
        .first(),
      db.prepare("SELECT COUNT(*) AS views, COUNT(DISTINCT visitor_hash) AS uniques FROM visits").first(),
      db
        .prepare("SELECT COUNT(*) AS views, COUNT(DISTINCT visitor_hash) AS uniques FROM visits WHERE day = ?")
        .bind(today)
        .first(),
      db
        .prepare(
          "SELECT day, COUNT(*) AS views, COUNT(DISTINCT visitor_hash) AS uniques FROM visits WHERE day >= ? GROUP BY day ORDER BY day"
        )
        .bind(from)
        .all(),
      db
        .prepare(
          "SELECT path AS name, COUNT(*) AS views, COUNT(DISTINCT visitor_hash) AS uniques FROM visits WHERE day >= ? GROUP BY path ORDER BY views DESC LIMIT 15"
        )
        .bind(from)
        .all(),
      db
        .prepare(
          "SELECT CASE WHEN referrer = '' THEN 'Direct' ELSE referrer END AS name, COUNT(*) AS views FROM visits WHERE day >= ? GROUP BY name ORDER BY views DESC LIMIT 15"
        )
        .bind(from)
        .all(),
      db
        .prepare(
          "SELECT CASE WHEN country = '' THEN 'Unknown' ELSE country END AS name, COUNT(*) AS views FROM visits WHERE day >= ? GROUP BY name ORDER BY views DESC LIMIT 20"
        )
        .bind(from)
        .all(),
      db
        .prepare(
          "SELECT browser AS name, COUNT(*) AS views FROM visits WHERE day >= ? GROUP BY browser ORDER BY views DESC LIMIT 10"
        )
        .bind(from)
        .all(),
      db
        .prepare("SELECT os AS name, COUNT(*) AS views FROM visits WHERE day >= ? GROUP BY os ORDER BY views DESC LIMIT 10")
        .bind(from)
        .all(),
      db
        .prepare(
          "SELECT device AS name, COUNT(*) AS views FROM visits WHERE day >= ? GROUP BY device ORDER BY views DESC LIMIT 5"
        )
        .bind(from)
        .all(),
      db
        .prepare(
          "SELECT ts, day, path, referrer, country, device, browser, os FROM visits ORDER BY ts DESC LIMIT 100"
        )
        .all(),
    ]);

  return json(
    {
      generatedAt: Math.floor(Date.now() / 1000),
      days,
      totals: {
        views: Number(totals?.views || 0),
        uniques: Number(totals?.uniques || 0),
        allTimeViews: Number(allTime?.views || 0),
        allTimeUniques: Number(allTime?.uniques || 0),
        todayViews: Number(todayRow?.views || 0),
        todayUniques: Number(todayRow?.uniques || 0),
      },
      daily: (daily.results || []).map((r) => ({
        day: r.day,
        views: Number(r.views || 0),
        uniques: Number(r.uniques || 0),
      })),
      topPaths: (topPaths.results || []).map((r) => ({
        name: r.name,
        views: Number(r.views || 0),
        uniques: Number(r.uniques || 0),
      })),
      topReferrers: (referrers.results || []).map((r) => ({ name: r.name, views: Number(r.views || 0) })),
      countries: (countries.results || []).map((r) => ({ name: r.name, views: Number(r.views || 0) })),
      browsers: (browsers.results || []).map((r) => ({ name: r.name, views: Number(r.views || 0) })),
      os: (oses.results || []).map((r) => ({ name: r.name, views: Number(r.views || 0) })),
      devices: (devices.results || []).map((r) => ({ name: r.name, views: Number(r.views || 0) })),
      recent: (recent.results || []).map((r) => ({
        ts: Number(r.ts),
        day: r.day,
        path: r.path,
        referrer: r.referrer,
        country: r.country,
        device: r.device,
        browser: r.browser,
        os: r.os,
      })),
    },
    200,
    cors
  );
}

function normalizePath(raw) {
  if (typeof raw !== "string") return "/";
  let p = raw.split("#")[0].split("?")[0];
  if (!p.startsWith("/")) p = "/" + p;
  p = p.replace(/\/{2,}/g, "/").slice(0, 200);
  return p || "/";
}

function sanitizeReferrer(raw, originHeader) {
  if (typeof raw !== "string" || !raw) return "";
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
  host = host.replace(/^www\./, "").slice(0, 120);
  let originHost = "";
  try {
    if (originHeader) originHost = new URL(originHeader).hostname.toLowerCase().replace(/^www\./, "");
  } catch {}
  if (originHost && host === originHost) return "";
  if (host === "maliezechrys.netlify.app" || host === "chrystalme.github.io") return "";
  return host;
}

function parseDevice(ua) {
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) && !/Mobile/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) return "mobile";
  return "desktop";
}

function parseBrowser(ua) {
  if (/Edg\//.test(ua) || /EdgA\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/Chrome\/|CriOS\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua) && !/Chrome|Chromium|Android/.test(ua)) return "Safari";
  return "Other";
}

function parseOS(ua) {
  if (/iPhone|iPad|iPod/.test(ua)) return "iOS";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/Mac OS X|Macintosh/.test(ua)) return "macOS";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Linux/.test(ua)) return "Linux";
  return "Other";
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ua = new Uint8Array(ha);
  const ub = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}
