"use strict";

try {
  require("dotenv").config();
} catch (e) {
  // dotenv is optional; CloudLinux / LiteSpeed inject env vars themselves
}

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Fastify = require("fastify");
const rateLimit = require("@fastify/rate-limit");
const { normalizeIP } = rateLimit;
const { hasCredentials } = require("./lib/google");
const { ROOT_FOLDER_ID } = require("./lib/config");
const agents = require("./lib/agents");
const listings = require("./lib/listings");
const activity = require("./lib/activity");
const attendance = require("./lib/attendance");
const activityDb = require("./lib/activityDb");
const appDb = require("./lib/appDb");
const propertyStore = require("./lib/propertyStore");
const supportDb = require("./lib/supportDb");
const listingMirror = require("./lib/listingMirror");
const appMaintenance = require("./lib/appMaintenance");
const agentManage = require("./lib/agentManage");
const formListingDrive = require("./lib/formListingDrive");
const activityBackup = require("./lib/activityBackup");
const activityReminder = require("./lib/activityReminder");
const importer = require("./lib/import");
const formListing = require("./lib/formListing");
const parser = require("./lib/parser");
const revision = require("./lib/revision");
const saran = require("./lib/saran");
const buyer = require("./lib/buyer");
const favorites = require("./lib/favorites");
const filterAi = require("./lib/filterAi");
const pasteAi = require("./lib/pasteAi");
const listingAi = require("./lib/listingAi");
const revisionAi = require("./lib/revisionAi");
const dashboardAi = require("./lib/dashboardAi");
const settings = require("./lib/settings");
const corrections = require("./lib/corrections");
const review = require("./lib/review");
const push = require("./lib/push");
const notifications = require("./lib/notifications");
const { hashFile } = require("./lib/assetVersion");
const session = require("./lib/session");
const googleSignIn = require("./lib/googleSignIn");
const access = require("./lib/access");
const extraDb = require("./lib/extraDb");
const adminLog = require("./lib/adminLog");
const owners = require("./lib/owners");
const rentals = require("./lib/rentals");
const areaGeo = require("./lib/areaGeo");
const pengumuman = require("./lib/pengumuman");
const pengingat = require("./lib/pengingat");
const leads = require("./lib/leads");
const dashboard = require("./lib/dashboard");
const agentPrefs = require("./lib/agentPrefs");
const surveys = require("./lib/surveys");
const goals = require("./lib/goals");
const coach = require("./lib/coach");
const closingValues = require("./lib/closingValues");
const calendar = require("./lib/calendar");
const STATIC_DIR = path.join(__dirname, "static");
const HTML_DIR = path.join(__dirname, "html");
const BODY_LIMIT = 40 * 1024 * 1024;

const PAGE_FILES = {
  "/": "index.html",
  "/activity": "activity.html",
  "/scores": "scores.html",
  "/absen": "attendance.html",
  "/history": "history.html",
  "/closing": "closing.html",
  "/inputlisting": "inputlisting.html",
  "/form-listing": "formlisting.html",
  "/form-listing-review": "formlistingreview.html",
  "/revisi-listing": "revisilisting.html",
  "/revisi-review": "revisireview.html",
  "/import-monitor": "importmonitor.html",
  "/kelola-agen": "kelolaagen.html",
  "/log-harian": "logharian.html",
  "/log-harian/form": "logharian.html",
  "/pemilik": "pemilik.html",
  "/leads": "leads.html",
  "/jadwal": "jadwal.html",
  "/saran": "saran.html",
  "/kebutuhan": "kebutuhan.html",
  "/kalkulator": "kalkulator.html",
  "/pengumuman": "pengumuman.html",
  "/pengingat": "pengingat.html",
  "/peta": "peta.html",
  "/dashboard": "dashboard.html",
  "/favorit": "favorit.html",
  "/pengaturan": "pengaturan.html",
  "/koreksi": "koreksi.html",
  "/target": "target.html",
  "/coach": "coach.html"
};

// Every page requires login, including "/" — an unauthenticated visitor is
// bounced to Google sign-in before any page's HTML/JS ever reaches the
// browser (rather than relying on a client-side modal, which can be
// inspected away).
const PUBLIC_ROUTES = new Set([]);

// Content-hashed asset URLs: the hash is derived from the file's own
// bytes, so any edit to styles-v2.css / hepi-api.js / textsize.js /
// preview-modal.js / image-compress.js changes
// the URL automatically — both the browser's Service Worker cache and the
// host's edge cache (which was ignoring cache-busting query strings) treat
// a changed path as a brand-new resource, no manual rename needed anymore.
function assetUrl(relPath) {
  const abs = path.join(STATIC_DIR, relPath);
  let hash = hashFile(abs);
  if (relPath === "js/hepi-api.js") {
    // The served hepi-api.js response embeds the service worker's hashed
    // URL. Include that worker hash here too so a changed worker can't remain
    // hidden behind the browser's immutable cache for the old JS asset URL.
    hash += hashFile(path.join(STATIC_DIR, "sw-v2.js"));
  }
  return "/assets/" + hash + "/" + relPath;
}

function sendHtml(reply, filename) {
  const file = path.join(HTML_DIR, filename);
  let html = fs.readFileSync(file, "utf8");
  html = html
    .replace('href="/styles-v2.css"', 'href="' + assetUrl("styles-v2.css") + '"')
    .replace('src="/js/hepi-api.js"', 'src="' + assetUrl("js/hepi-api.js") + '"')
    .replace('src="/js/hepi-auth.js"', 'src="' + assetUrl("js/hepi-auth.js") + '"')
    .replace('src="/js/textsize.js"', 'src="' + assetUrl("js/textsize.js") + '"')
    .replace('src="/js/preview-modal.js"', 'src="' + assetUrl("js/preview-modal.js") + '"')
    .replace('src="/js/image-compress.js"', 'src="' + assetUrl("js/image-compress.js") + '"')
    .replace('src="/js/contact-pick.js"', 'src="' + assetUrl("js/contact-pick.js") + '"')
    .replace('src="/js/push-client.js"', 'src="' + assetUrl("js/push-client.js") + '"')
    .replace('src="/js/ai-box.js"', 'src="' + assetUrl("js/ai-box.js") + '"')
    .replace('src="/js/broadcast.js"', 'src="' + assetUrl("js/broadcast.js") + '"')
    .replace('src="/js/rupiah.js"', 'src="' + assetUrl("js/rupiah.js") + '"')
    .replace('src="/js/listing-filter.js"', 'src="' + assetUrl("js/listing-filter.js") + '"')
    .replace('href="/vendor/leaflet/leaflet.css"', 'href="' + assetUrl("vendor/leaflet/leaflet.css") + '"')
    .replace('src="/vendor/leaflet/leaflet.js"', 'src="' + assetUrl("vendor/leaflet/leaflet.js") + '"');
  // The role menu (bottom bar on phones, sidebar on computers). It stays
  // idle unless /api/me says this account uses the new menu.
  // Dark mode is set in <head>, before the page is drawn, so it never
  // flashes white first.
  const themeScript = '<script src="' + assetUrl("js/hepi-theme.js") + '"></script>';
  const headEnd = html.indexOf("</head>");
  if (headEnd >= 0) html = html.slice(0, headEnd) + themeScript + "\n" + html.slice(headEnd);
  // hepi-announce.js: the pop-up for an unread Penting announcement.
  const navScript = ["js/hepi-nav.js", "js/hepi-announce.js"]
    .map((file) => '<script src="' + assetUrl(file) + '"></script>').join("\n");
  const bodyEnd = html.lastIndexOf("</body>");
  html = bodyEnd >= 0 ? html.slice(0, bodyEnd) + navScript + "\n" + html.slice(bodyEnd) : html + navScript;
  // Pages keep linking /manifest.webmanifest: Chrome ties an installed app to
  // its manifest's address, so a renamed manifest can stop it from picking up
  // a new icon. Change the icon file names inside the manifest instead.
  html = html
    .replaceAll(
      '<link rel="icon" href="/icons/icon-192.png">',
      '<link rel="icon" type="image/png" sizes="64x64" href="/favicon-v4.png">'
    )
    .replaceAll('href="/icons/icon-192.png"', 'href="/icons/hepi-icon-192-v3.png"');
  // Keep Apple's Home Screen icon beside the manifest near the start of
  // <head>; some install flows scan metadata before reaching page scripts.
  const appleIconLink = '<link rel="apple-touch-icon" sizes="180x180" type="image/png" href="/apple-touch-icon-v5.png">';
  const appleIconTag = /<link\b(?=[^>]*\brel=["']apple-touch-icon(?:-precomposed)?["'])[^>]*>/i;
  if (appleIconTag.test(html)) {
    html = html.replace(appleIconTag, appleIconLink);
  } else {
    html = html.replace(/<head\b[^>]*>/i, function(head) {
      return head + "\n  " + appleIconLink;
    });
  }
  return reply.type("text/html; charset=utf-8").send(html);
}

const ASSET_CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  // Images that leaflet.css points to.
  ".png": "image/png"
};

function registerAssetRoute(app) {
  app.get("/assets/:hash/*", async (req, reply) => {
    const rel = String(req.params["*"] || "");
    const abs = path.normalize(path.join(STATIC_DIR, rel));
    if (abs !== STATIC_DIR && !abs.startsWith(STATIC_DIR + path.sep)) {
      return reply.status(400).send("Bad path");
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      return reply.status(404).send("Not found");
    }

    let body = fs.readFileSync(abs);
    if (rel === "js/hepi-api.js") {
      // rewrite the SW registration to this same content-hashed scheme
      const swHash = hashFile(path.join(STATIC_DIR, "sw-v2.js"));
      body = Buffer.from(
        body.toString("utf8").replace('"/sw-v2.js"', '"/assets/' + swHash + '/sw-v2.js"')
      );
    }

    const ext = path.extname(abs).toLowerCase();
    const response = reply
      .header("Cache-Control", "public, max-age=31536000, immutable")
      .type(ASSET_CONTENT_TYPES[ext] || "application/octet-stream");
    if (rel === "sw-v2.js") response.header("Service-Worker-Allowed", "/");
    response.send(body);
  });
}

function credsOrThrow() {
  if (!hasCredentials()) {
    const err = new Error("Google credentials are not configured. Set GOOGLE_OAUTH_* or GOOGLE_APPLICATION_CREDENTIALS (see .env.example).");
    err.statusCode = 503;
    throw err;
  }
  if (!process.env.GOOGLE_SHEETS_ID) {
    const err = new Error("GOOGLE_SHEETS_ID is not set.");
    err.statusCode = 503;
    throw err;
  }
  if (!ROOT_FOLDER_ID) {
    const err = new Error("GOOGLE_DRIVE_ROOT_FOLDER_ID is not set.");
    err.statusCode = 503;
    throw err;
  }
}

function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a == null ? "" : a));
  const bufB = Buffer.from(String(b == null ? "" : b));
  if (bufA.length !== bufB.length) {
    // still run a compare of equal length so a wrong-length token takes the
    // same time as a right-length one, rather than short-circuiting here
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function isHttps(req) {
  return String(process.env.PUBLIC_HTTPS || "").toLowerCase() === "true" || req.protocol === "https";
}

function maintenanceModeEnabled() {
  return ["1", "true", "yes", "on"].includes(String(process.env.MAINTENANCE_MODE || "").trim().toLowerCase());
}

const MAINTENANCE_HTML = "<!doctype html><html lang=\"id\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Sedang Maintenance</title><body style=\"font:16px system-ui,sans-serif;max-width:38rem;margin:15vh auto;padding:0 1.25rem;color:#222\"><h1>Situs sedang maintenance</h1><p>Situs sedang diperbarui. Silakan coba kembali nanti.</p></body></html>";

function trustedProxySetting() {
  const values = String(process.env.TRUST_PROXY_CIDRS || "")
    .split(/[;,\s]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  return values.length ? values : false;
}

function rateLimitKey(req) {
  try {
    const s = sessionFrom(req);
    const code = String(s && s.agentCode || "").toUpperCase().trim();
    if (code) return "agent:" + code;
  } catch (e) {
    // Invalid cookies fall back to an IP bucket; the route will still reject them.
  }
  return "ip:" + normalizeIP(req.ip, 64);
}

// The path the request was routed to. Hooks must not test the raw req.url:
// the router decodes it first, so "/%61pi/sold" still reaches "/api/sold"
// while req.url.startsWith("/api/") is false. The matched route pattern is
// used when there is one; wildcard routes (static files, 404s) fall back
// to the decoded path.
function requestPath(req) {
  const route = req.routeOptions && req.routeOptions.url;
  if (route && route.indexOf("*") === -1) return route;
  const raw = String(req.url || "").split("?", 1)[0];
  try {
    return decodeURIComponent(raw);
  } catch (e) {
    return raw;
  }
}

function etagMatches(ifNoneMatch, tag) {
  return String(ifNoneMatch || "").split(",").some((t) => t.trim().replace(/^W\//, "") === tag);
}

function isApiOrAuthPath(path) {
  return path.startsWith("/api/") || path.startsWith("/auth/");
}

function sameOriginRequest(req) {
  const origin = String(req.headers.origin || "");
  const configured = String(process.env.PUBLIC_ORIGIN || "").trim();
  if (!origin || !configured) return false;
  try {
    return new URL(origin).origin === new URL(configured).origin;
  } catch (e) {
    return false;
  }
}

function setCookie(reply, req, name, value, maxAgeSeconds) {
  const parts = [
    name + "=" + encodeURIComponent(value),
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=" + maxAgeSeconds
  ];
  if (isHttps(req)) parts.push("Secure");
  reply.header("Set-Cookie", parts.join("; "));
}

function clearCookie(reply, req, name) {
  setCookie(reply, req, name, "", 0);
}

function sessionFrom(req) {
  const cookies = session.parseCookies(req.headers.cookie);
  return session.verifySessionCookie(cookies[session.COOKIE_NAME]);
}

function requireSession(req) {
  const s = sessionFrom(req);
  if (!s) {
    const err = new Error("Login dulu.");
    err.statusCode = 401;
    throw err;
  }
  return s;
}

// Only a path on this site. Browsers read "/\evil.example" (and paths with
// tabs or newlines) as "//evil.example", so those are refused, and the
// value is re-read as a URL to be sure it stays on this origin.
function safeReturnTo(raw) {
  const value = String(raw || "");
  if (!value.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(value)) return "/";
  const base = "https://return-to.invalid";
  try {
    const url = new URL(value, base);
    if (url.origin !== base) return "/";
    return url.pathname + url.search + url.hash;
  } catch (e) {
    return "/";
  }
}

// WhatsApp's own server fetches a shared link to build its chat preview
// card — anonymously, no cookies — so it would otherwise just hit the
// login redirect and never see the listing. This lets ONLY that specific
// crawler read a listing's title/photo via Open Graph tags; every real
// visitor (any other User-Agent) still goes through the full login gate
// untouched.
const WHATSAPP_BOT_UA_RE = /whatsapp/i;

function isWhatsAppBot(req) {
  return WHATSAPP_BOT_UA_RE.test(String(req.headers["user-agent"] || ""));
}

function escapeHtmlAttr(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sendListingPreview(req, reply, fileId) {
  let item = null;
  try {
    credsOrThrow();
    const list = await listings.getListings();
    item = list.find((x) => String(x.fileId) === String(fileId)) || null;
  } catch (e) {
    item = null;
  }

  const title = item
    ? (item.tipe || "Properti") + " di " + (item.area || "") + " — Rp " + Number(item.harga || 0).toLocaleString("id-ID")
    : "HEPI Property Listings";
  const description = item
    ? [item.kategori, item.tipe, item.area].filter(Boolean).join(" ")
    : "Cari listing properti di HEPI Property.";
  const image = item && item.thumbnail
    ? "https://lh3.googleusercontent.com/d/" + encodeURIComponent(item.thumbnail) + "=w1600"
    : "";
  const url = req.protocol + "://" + req.headers.host + "/?id=" + encodeURIComponent(fileId);

  const html = "<!doctype html>\n<html><head>\n"
    + '<meta charset="utf-8">\n'
    + '<meta property="og:type" content="website">\n'
    + '<meta property="og:title" content="' + escapeHtmlAttr(title) + '">\n'
    + '<meta property="og:description" content="' + escapeHtmlAttr(description) + '">\n'
    + (image ? '<meta property="og:image" content="' + escapeHtmlAttr(image) + '">\n' : "")
    + '<meta property="og:url" content="' + escapeHtmlAttr(url) + '">\n'
    + "<title>" + escapeHtmlAttr(title) + "</title>\n"
    + "</head><body></body></html>";

  return reply.type("text/html; charset=utf-8").send(html);
}

let cronQueryTokenWarned = false;

function logSafeError(err) {
  if (!err || typeof err !== "object") return err;
  const out = { type: err.name || "Error", message: String(err.message || "") };
  if (err.code !== undefined) out.code = err.code;
  const status = err.statusCode || err.status || (err.response && err.response.status);
  if (status) out.status = status;
  if (err.stack) out.stack = String(err.stack);
  return out;
}

async function readMultipart(req) {
  const fields = {};
  const files = {};
  const parts = req.parts();
  for await (const part of parts) {
    if (part.file) {
      const buf = await part.toBuffer();
      files[part.fieldname] = buf;
      files[part.fieldname + "Mime"] = part.mimetype;
      files[part.fieldname + "Name"] = part.filename;
    } else {
      fields[part.fieldname] = part.value;
    }
  }
  ["nego", "fullBangunan", "useOwnNarrative"].forEach((k) => {
    if (fields[k] === "true" || fields[k] === "1") fields[k] = true;
    if (fields[k] === "false" || fields[k] === "0") fields[k] = false;
  });
  return { fields, files };
}

async function build() {
  const app = Fastify({
    // Per-request access lines are logged at "info". On the hosting account
    // they end up in an ever-growing log file, so production defaults to
    // warnings and errors only. Set LOG_LEVEL=info temporarily to debug.
    logger: {
      level: String(process.env.LOG_LEVEL || "warn").trim().toLowerCase(),
      // Google API errors carry the request config, including the
      // "Authorization: Bearer ..." header, and MySQL errors carry the SQL
      // with its values. Only the parts needed to debug are written.
      serializers: { err: logSafeError }
    },
    bodyLimit: BODY_LIMIT,
    trustProxy: trustedProxySetting()
  });

  if (activityDb.enabled()) await activityDb.checkSchema();
  if (appDb.enabled()) await appDb.checkSchema();
  if (propertyStore.enabled()) await propertyStore.checkSchema();
  await supportDb.ensureSchema(app.log);
  await extraDb.ensureSchema(app.log);

  await app.register(rateLimit, {
    global: true,
    max: 180,
    timeWindow: "1 minute",
    cache: 10000,
    ipv6Subnet: 64,
    keyGenerator: rateLimitKey,
    allowList: (req) => !isApiOrAuthPath(requestPath(req)),
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: "Too Many Requests",
      message: "Terlalu banyak permintaan. Coba lagi sebentar."
    })
  });

  await app.register(require("@fastify/multipart"), {
    // Form Listing submit sends 1 form file + up to 5 property photos (each
    // under its own field name — property1..property5, see formListing.js).
    // Original 3–5 MB photos fit without resizing, while one request is capped.
    // Text fields are capped too: no form sends more than ~35 fields, and
    // the longest one (a narrative) is far below 512 KB.
    limits: { fileSize: 20 * 1024 * 1024, files: 8, fields: 60, fieldSize: 512 * 1024, parts: 68 }
  });

  app.addHook("onRequest", async (req, reply) => {
    if (!maintenanceModeEnabled()) return;
    const pathname = requestPath(req);
    if (["/auth/google", "/auth/google/callback", "/auth/logout"].includes(pathname)) return;

    const currentSession = sessionFrom(req);
    if (currentSession && currentSession.agentCode) {
      try {
        await agents.requireAdmin(currentSession.agentCode);
        return;
      } catch (e) {
        // Fail closed if the current account is not an active admin.
      }
    } else if (req.method === "GET" && Object.prototype.hasOwnProperty.call(PAGE_FILES, pathname)
      && !req.query.ssoError && !isWhatsAppBot(req)) {
      return reply.redirect("/auth/google?returnTo=" + encodeURIComponent(req.url));
    }

    return reply.code(503)
      .header("Retry-After", "600")
      .type("text/html; charset=utf-8")
      .send(MAINTENANCE_HTML);
  });

  await app.register(require("@fastify/static"), {
    root: STATIC_DIR,
    prefix: "/",
    index: false,
    decorateReply: false
  });

  // Upload and body limits from Fastify come with English messages.
  const LIMIT_MESSAGES = {
    FST_REQ_FILE_TOO_LARGE: "File terlalu besar (maksimal 20 MB per file).",
    FST_FILES_LIMIT: "Terlalu banyak file dalam satu kiriman.",
    FST_PARTS_LIMIT: "Kiriman terlalu besar.",
    FST_FIELDS_LIMIT: "Kiriman terlalu besar.",
    FST_ERR_CTP_BODY_TOO_LARGE: "Kiriman terlalu besar."
  };

  app.setErrorHandler((err, req, reply) => {
    if (err && LIMIT_MESSAGES[err.code]) {
      err.message = LIMIT_MESSAGES[err.code];
      if (!err.statusCode || err.statusCode >= 500) err.statusCode = 413;
    }
    const status = err.statusCode || 500;
    // Expected 4xx answers (not logged in, no access, invalid input) are not
    // server faults; keep them out of the production log.
    if (status >= 500) req.log.error(err);
    else req.log.info({ statusCode: status, msg: err.message }, "request rejected");
    const message = status >= 500 ? "Terjadi kesalahan pada server." : (err.message || "Permintaan gagal.");
    reply.status(status).send({ error: message });
  });

  app.addHook("onRequest", async (req, reply) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return;
    if (requestPath(req).startsWith("/api/cron/")) return;
    if (!sameOriginRequest(req)) {
      return reply.code(403).send({ error: "Permintaan lintas situs ditolak." });
    }
  });

  // A session cookie stays valid for 30 days, so an agent who is turned
  // off (or removed) in Kelola Agen is signed out on the next request
  // instead. Agent data is cached for 30 seconds, so this costs no extra
  // lookup on most requests. If the agent data cannot be read at all, the
  // request goes on and the route's own checks decide.
  const SESSION_CHECK_SKIP = new Set(["/api/health", "/api/push/vapid-public-key"]);
  app.addHook("onRequest", async (req, reply) => {
    const path = requestPath(req);
    const isPage = req.method === "GET" && Object.prototype.hasOwnProperty.call(PAGE_FILES, path);
    if (!isPage && !path.startsWith("/api/")) return;
    if (SESSION_CHECK_SKIP.has(path) || path.startsWith("/api/cron/")) return;
    const s = sessionFrom(req);
    if (!s || !s.agentCode) return;
    let agent = null;
    try {
      agent = await agents.requireAgent(s.agentCode);
    } catch (err) {
      if (err && err.statusCode !== 401) return;
    }
    if (agent) {
      // FEATURE_NAV=on: a page outside this role's menu goes back to Cari
      // Listing, and its page-only API answers 403. Leads, Pemilik and Log
      // Harian are checked this way whatever FEATURE_NAV is.
      const page = isPage ? path : access.pageForApi(path);
      if (page && !access.canOpenPage(agent, page)) {
        if (isPage) return reply.redirect("/");
        return reply.code(403).send({ error: "Menu ini tidak tersedia untuk akun kamu." });
      }
      return;
    }
    clearCookie(reply, req, session.COOKIE_NAME);
    if (path === "/api/me") return reply.send({ loggedIn: false });
    if (isPage) return reply.redirect("/?ssoError=not_whitelisted");
    return reply.code(401).send({ error: "Login dulu." });
  });

  // Some hosts front this app with LiteSpeed's page cache, which can cache a
  // dynamic response (e.g. the login-required redirect, or a page's HTML)
  // per visitor even though nothing here is meant to be edge-cached — the
  // hashed /assets/* routes already handle their own long-lived caching.
  // X-LiteSpeed-Cache-Control is LiteSpeed's own opt-out header, honored by
  // its cache engine regardless of any control-panel cache configuration.
  app.addHook("onSend", async (req, reply, payload) => {
    const pathname = requestPath(req);
    if (!pathname.startsWith("/assets/")) {
      reply.header("X-LiteSpeed-Cache-Control", "no-cache");
    }
    if ((isApiOrAuthPath(pathname) || Object.prototype.hasOwnProperty.call(PAGE_FILES, pathname))
      && !reply.getHeader("cache-control")) {
      reply.header("Cache-Control", "private, no-store");
    }
    reply.header("X-Content-Type-Options", "nosniff");
    if (!reply.getHeader("x-frame-options")) reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    reply.header("Permissions-Policy", "geolocation=(self)");
    if (isHttps(req)) reply.header("Strict-Transport-Security", "max-age=31536000");
    return payload;
  });

  Object.keys(PAGE_FILES).forEach((route) => {
    const file = PAGE_FILES[route];
    app.get(route, async (req, reply) => {
      if (route === "/" && req.query.id && isWhatsAppBot(req)) {
        return sendListingPreview(req, reply, req.query.id);
      }
      // Let the client render the SSO error once so it can show a useful
      // message instead of immediately starting another OAuth round-trip.
      const isSsoErrorPage = route === "/" && req.query.ssoError;
      if (!PUBLIC_ROUTES.has(route) && !sessionFrom(req) && !isSsoErrorPage) {
        // req.url (not the bare route) so a shared detail link's query
        // string (e.g. "/?id=xxxx") survives the login round-trip instead
        // of dropping the visitor onto the generic search page afterward.
        return reply.redirect("/auth/google?returnTo=" + encodeURIComponent(req.url));
      }
      return sendHtml(reply, file);
    });
  });

  registerAssetRoute(app);

  app.get("/api/health", async () => ({
    ok: true,
    google: hasCredentials(),
    sheets: !!process.env.GOOGLE_SHEETS_ID
  }));

  // Digital Asset Links for the HEPI Android app (android/): Chrome reads
  // this to open the site full screen in the app and to let the app and
  // the page exchange messages (the app's contact picker). ANDROID_APP_SHA256
  // lists the SHA-256 fingerprints of the keys the APK is signed with.
  app.get("/.well-known/assetlinks.json", async (req, reply) => {
    const pkg = String(process.env.ANDROID_APP_PACKAGE || "com.hepiproperty.management").trim();
    const prints = String(process.env.ANDROID_APP_SHA256 || "")
      .split(/[,\s]+/)
      .map((value) => value.trim().toUpperCase())
      .filter((value) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value));
    if (!prints.length || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)) {
      // Not set up yet: no caching, so Chrome sees the fingerprint as soon as it is set.
      reply.header("Cache-Control", "no-store");
      return [];
    }
    reply.header("Cache-Control", "public, max-age=3600");
    return [{
      relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.use_as_origin"],
      target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: prints }
    }];
  });

  app.get("/auth/google", {
    config: { rateLimit: { max: 120, timeWindow: "10 minutes", groupId: "google-login" } }
  }, async (req, reply) => {
    if (!googleSignIn.hasCredentials()) {
      const err = new Error("Google sign-in belum dikonfigurasi.");
      err.statusCode = 503;
      throw err;
    }
    const returnTo = safeReturnTo(req.query.returnTo);
    const state = crypto.randomBytes(16).toString("hex");
    setCookie(reply, req, "hepi_oauth_state", state + "|" + returnTo, 600);
    return reply.redirect(googleSignIn.getAuthUrl(state));
  });

  app.get("/auth/google/callback", {
    config: { rateLimit: { max: 240, timeWindow: "10 minutes", groupId: "google-callback" } }
  }, async (req, reply) => {
    const cookies = session.parseCookies(req.headers.cookie);
    const stored = String(cookies.hepi_oauth_state || "");
    clearCookie(reply, req, "hepi_oauth_state");
    const [storedState, storedReturnTo] = stored.split("|");
    const returnTo = safeReturnTo(storedReturnTo);
    const state = String(req.query.state || "");
    const code = String(req.query.code || "");
    if (!storedState || !session.timingSafeEqual(state, storedState)) {
      return reply.redirect("/?ssoError=state");
    }
    if (!code) {
      return reply.redirect("/?ssoError=state");
    }

    let profile;
    try {
      profile = await googleSignIn.verifyCallback(code);
    } catch (e) {
      req.log.error(e);
      return reply.redirect("/?ssoError=oauth");
    }
    if (!profile.emailVerified || !profile.email) {
      return reply.redirect("/?ssoError=not_whitelisted");
    }

    credsOrThrow();
    const agent = await agents.findAgentByEmail(profile.email);
    if (!agent || !agents.isAgentActive(agent)) {
      return reply.redirect("/?ssoError=not_whitelisted");
    }

    const cookieValue = session.createSessionCookie({
      agentCode: agent.kode,
      nama: agent.nama || agent.kode,
      status: agent.status || "",
      email: profile.email
    });
    setCookie(reply, req, session.COOKIE_NAME, cookieValue, session.MAX_AGE_MS / 1000);
    return reply.redirect(returnTo);
  });

  app.get("/auth/logout", async (req, reply) => {
    clearCookie(reply, req, session.COOKIE_NAME);
    return reply.redirect("/");
  });

  app.get("/api/me", async (req) => {
    const s = sessionFrom(req);
    if (!s) return { loggedIn: false };
    // Fresh status from Data Agen when it can be read (cached 30 seconds),
    // so a role changed in Kelola Agen shows in the menu right away.
    let agent = { kode: s.agentCode, status: s.status };
    try {
      agent = await agents.requireAgent(s.agentCode);
    } catch (e) {}
    return {
      loggedIn: true,
      agentCode: s.agentCode,
      nama: s.nama,
      status: s.status,
      email: s.email,
      canManageAgents: agents.canManageAgents(agent),
      canInputClosing: agents.canInputClosing(agent),
      // The agent's own phone, for the optional "Hubungi" line in narratives,
      // and the agent's own text for it ("" = the default). It can only be
      // changed where the MySQL tables are available.
      hp: agent.hp || "",
      contactTemplate: await agentPrefs.getContactTemplate(s.agentCode),
      contactEditable: extraDb.enabled(),
      listingEditor: agents.isListingEditor(agent),
      adminPowers: agents.hasAdminPowers(agent),
      // When the Absen menu may show (the page checks again).
      meeting: (await settings.load().catch(() => null) || {}).meeting,
      nav: access.navFor(agent),
      features: access.featuresFor(agent)
    };
  });

  // ---- Pengaturan (FEATURE_PENGATURAN): super codes only ----

  const settingsRoute = (url, fn) => app.post(url, {
    config: { rateLimit: { max: 60, timeWindow: "10 minutes", groupId: "pengaturan" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {});
  });
  settingsRoute("/api/pengaturan", (code) => settings.page(code));
  settingsRoute("/api/pengaturan/skor", (code, body) => settings.saveSkor(code, body));
  settingsRoute("/api/pengaturan/meeting", (code, body) => settings.saveMeeting(code, body));

  // ---- Koreksi (FEATURE_KOREKSI): super codes only ----

  const correctionRoute = (url, fn) => app.post(url, {
    config: { rateLimit: { max: 200, timeWindow: "10 minutes", groupId: "koreksi" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {});
  });
  correctionRoute("/api/koreksi", (code) => corrections.page(code));
  correctionRoute("/api/koreksi/get", (code, body) => corrections.get(code, body));
  correctionRoute("/api/koreksi/aktivitas", (code, body) => corrections.saveActivity(code, body));
  correctionRoute("/api/koreksi/absen", (code, body) => corrections.saveAbsen(code, body));

  // Menu badges and the Penting pop-up, for every page: Pengingat and unread
  // Pengumuman.
  app.get("/api/me/badges", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return pengingat.badges(agentCode, req.log);
  });

  app.post("/api/me/kontak", {
    config: { rateLimit: { max: 30, timeWindow: "10 minutes", groupId: "me-kontak" } }
  }, async (req) => {
    const { agentCode } = requireSession(req);
    return agentPrefs.saveContactTemplate(agentCode, req.body || {});
  });

  app.get("/api/agents/manage", async (req) => {
    const { agentCode } = requireSession(req);
    return agentManage.listForManager(agentCode);
  });

  app.post("/api/agents/manage/save", {
    config: { rateLimit: { max: 30, timeWindow: "10 minutes", groupId: "agent-manage-save" } }
  }, async (req) => {
    const { agentCode } = requireSession(req);
    return agentManage.save(agentCode, req.body || {});
  });

  app.post("/api/agents/manage/audit", async (req) => {
    const { agentCode } = requireSession(req);
    const body = req.body || {};
    return agentManage.audit(agentCode, body.kode);
  });

  app.get("/api/attendance/status", {
    config: { rateLimit: { max: 30, timeWindow: "1 minute", groupId: "attendance-status" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return attendance.getStatus(agentCode, req.ip);
  });

  app.post("/api/attendance/submit", {
    config: { rateLimit: { max: 5, timeWindow: "15 minutes", groupId: "attendance-submit" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return attendance.submit(agentCode, req.ip, req.body || {});
  });

  // Sent compressed (brotli, else gzip) with an ETag: the browser keeps the
  // list and only gets it again when a listing changed (304 otherwise).
  app.get("/api/listings", async (req, reply) => {
    credsOrThrow();
    requireSession(req);
    await revision.backfillCompletedLastUpdated();
    const payload = await listings.getListingsPayload();
    reply.header("Cache-Control", "private, no-cache");
    reply.header("ETag", payload.etag);
    reply.header("Vary", "Accept-Encoding, Cookie");
    if (etagMatches(req.headers["if-none-match"], payload.etag)) return reply.code(304).send();
    reply.type("application/json; charset=utf-8");
    const accepts = String(req.headers["accept-encoding"] || "");
    if (payload.br && /\bbr\b/i.test(accepts)) {
      reply.header("Content-Encoding", "br");
      return reply.send(payload.br);
    }
    if (/\bgzip\b/i.test(accepts)) {
      reply.header("Content-Encoding", "gzip");
      return reply.send(payload.gzip);
    }
    return reply.send(payload.json);
  });

  // One listing, for the listing page opened from a shared link, so it does
  // not have to download every listing first.
  app.get("/api/listings/:id", async (req, reply) => {
    credsOrThrow();
    requireSession(req);
    const item = /^[A-Za-z0-9_-]{1,128}$/.test(String(req.params.id || ""))
      ? await listings.cachedListing(req.params.id)
      : null;
    if (!item) return reply.code(404).send({ error: "Listing tidak ditemukan." });
    return item;
  });

  app.post("/api/sold", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    const status = await listings.markAsSold(body.fileId, agentCode, body.status);
    // A Sewa listing made active again from here (the TERSEWA form off, or an
    // old page still open) has no lease left to remind about either.
    if (status === "UNSOLD") {
      await rentals.forgetListing(String(body.fileId || "").trim()).catch((err) => {
        req.log.warn({ err }, "Lease of an active listing could not be removed");
      });
    }
    return { status };
  });

  // TERSEWA: the SOLD flag of a Sewa listing, plus who rented it out and the
  // lease dates for its reminders.
  app.post("/api/tersewa/get", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return rentals.get(agentCode, req.body || {});
  });

  app.post("/api/tersewa", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return rentals.save(agentCode, req.body || {});
  });

  app.post("/api/tersewa/cancel", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return rentals.cancel(agentCode, req.body || {});
  });

  app.post("/api/hot", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    const status = await listings.markAsHot(body.fileId, agentCode, body.status);
    return { status };
  });

  app.get("/api/narrative/:id", async (req) => {
    credsOrThrow();
    requireSession(req);
    return listings.getNarrativeText(req.params.id);
  });

  app.get("/api/form-listing/property-photos/:id", async (req, reply) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const id = req.params.id;
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return reply.code(400).send({ error: "bad id" });
    const photos = await formListing.resolvePropertyPhotos(agentCode, id);
    return { photos };
  });

  // Form Listing files are private in Drive. The page loads them here: only
  // the submitting agent and admin/adminkantor get the bytes. Raster images
  // and PDFs are shown inline; anything else (e.g. SVG) is always a download.
  // Files opened on their own get no scripts, styles or plugins, even if a
  // file turns out not to be the picture it claims to be.
  const FILE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";
  const INLINE_FORM_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);
  async function sendFormListingFile(req, reply, forceDownload) {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const id = req.params.id;
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return reply.code(400).send("bad id");
    const file = await formListing.openAuthorizedFile(agentCode, id, req.headers["if-none-match"]);
    // Photos never change (an edit uploads new photo files), so the browser
    // may keep them for a day. The form file is rewritten when a submission
    // is edited: the browser keeps it but asks first, and gets a quick
    // "not modified" (no Drive download) when it is still the same.
    reply.header("Cache-Control", file.changesInPlace ? "private, no-cache" : "private, max-age=86400");
    reply.header("ETag", file.tag);
    if (file.notModified) return reply.code(304).send();
    const type = String(file.mimeType || "").toLowerCase();
    const inline = !forceDownload && String(req.query.download || "") !== "1" && INLINE_FORM_TYPES.has(type);
    const safeName = String(file.name || "download").replace(/["\\\r\n]/g, "");
    reply.header("Content-Type", inline ? type : (type === "application/pdf" ? type : "application/octet-stream"));
    reply.header("Content-Disposition", (inline ? "inline" : "attachment") + '; filename="' + safeName + '"');
    // Lets the browser and the PDF viewer show how far the download is.
    if (file.size) reply.header("Content-Length", String(file.size));
    // The PDF preview shows this response in an iframe on our own pages.
    // (A sandbox would stop the browser's PDF viewer, so PDFs go without.)
    if (inline && type === "application/pdf") reply.header("X-Frame-Options", "SAMEORIGIN");
    else reply.header("Content-Security-Policy", FILE_CSP);
    return reply.send(file.stream);
  }

  app.get("/api/form-listing/file/:id", async (req, reply) => sendFormListingFile(req, reply, false));

  // Older pages and bookmarks: same checks, always a download.
  app.get("/api/file-download/:id", async (req, reply) => sendFormListingFile(req, reply, true));

  app.get("/api/listing-original-download/:id", async (req, reply) => {
    credsOrThrow();
    requireSession(req);
    const id = req.params.id;
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return reply.code(400).send("bad id");
    const photo = await listings.openActiveListingPhoto(id, { withName: true });
    const name = String(photo.name || "foto-listing").replace(/["\\\r\n]/g, "");
    reply.header("Content-Type", photo.mimeType);
    reply.header("Content-Disposition", 'attachment; filename="' + name + '"');
    reply.header("Content-Security-Policy", FILE_CSP);
    reply.header("Cache-Control", "private, no-store");
    if (photo.size) reply.header("Content-Length", String(photo.size));
    return reply.send(photo.stream);
  });

  app.get("/api/listing-share-image/:id", async (req, reply) => {
    credsOrThrow();
    requireSession(req);
    const id = req.params.id;
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return reply.code(400).send("bad id");
    const photo = await listings.openActiveListingPhoto(id);
    // The page adds ?v=<active photo ID>. While that still matches, the
    // browser may keep the bytes, so sharing the same listing again is
    // instant; a new active photo gets a new URL.
    const version = String(req.query.v || "");
    reply.header("Content-Type", photo.mimeType);
    reply.header("Content-Security-Policy", FILE_CSP);
    reply.header("Cache-Control", version && version === photo.photoId ? "private, max-age=86400" : "private, no-store");
    if (photo.size) reply.header("Content-Length", String(photo.size));
    return reply.send(photo.stream);
  });

  app.post("/api/agents", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    const which = String(body.for || "listing").toLowerCase();
    if (which === "closing") return activity.getActiveAgentsForClosing(agentCode);
    return listings.getActiveAgentsForListing(agentCode);
  });

  // A card made from a Form Listing carries fromFormId. The submission must
  // still be open, only one admin at a time can save it, and it is marked
  // Selesai once its listing is saved. (Marked after the save, not inside
  // it: both use the same write lock.)
  const formInputBusy = new Set();
  async function saveInputListing(agentCode, payload, files) {
    const fromFormId = String((payload && payload.fromFormId) || "").trim();
    if (!fromFormId) return listings.submitOneListing(agentCode, payload, files);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(fromFormId)) {
      const err = new Error("Form Listing untuk kartu ini tidak valid.");
      err.statusCode = 400;
      throw err;
    }
    const busy = () => {
      const err = new Error("Form Listing ini sedang disimpan oleh admin lain. Tunggu sebentar, lalu cek Review Form.");
      err.statusCode = 409;
      return err;
    };
    if (formInputBusy.has(fromFormId)) throw busy();
    formInputBusy.add(fromFormId);
    try {
      const run = await supportDb.withNamedLock("form-input:" + fromFormId, async () => {
        await formListing.requireOpenForInput(agentCode, fromFormId);
        const result = await listings.submitOneListing(agentCode, payload, files);
        // The owner given on Tambah Listing now belongs to the listing.
        await owners.moveFormToListing(fromFormId, result.fileId).catch((err) => {
          app.log.warn({ err }, "Owner could not be moved to the new listing");
        });
        try {
          await formListing.markDone(agentCode, fromFormId);
          return Object.assign({}, result, { formDone: true });
        } catch (err) {
          return Object.assign({}, result, { formDone: false, formDoneError: (err && err.message) || String(err) });
        }
      });
      if (!run.locked) throw busy();
      return run.value;
    } finally {
      formInputBusy.delete(fromFormId);
    }
  }

  app.post("/api/input-listing", {
    config: { rateLimit: { max: 10, timeWindow: "15 minutes", groupId: "listing-upload" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    // Checked before the upload is read, so nobody else can make the
    // server hold their files in memory.
    await agents.requireListingEditor(agentCode);
    const isMulti = typeof req.isMultipart === "function" && req.isMultipart();
    // A phone that retries after "Koneksi terlalu lama" sends the same
    // requestId again and gets the first answer instead of a second listing.
    if (isMulti) {
      const { fields, files } = await readMultipart(req);
      return supportDb.runOnce("input-listing", fields.requestId, agentCode,
        () => saveInputListing(agentCode, fields, files));
    }
    const body = req.body || {};
    return supportDb.runOnce("input-listing", body.requestId, agentCode,
      () => saveInputListing(agentCode, body, {}));
  });

  // Input Listing from a Form Listing: the agent's narrative read into the
  // card's fields, for the admin to check.
  app.post("/api/input-listing/read-narrative", async (req) => {
    const { agentCode } = requireSession(req);
    await agents.requireListingEditor(agentCode);
    const list = Array.isArray((req.body || {}).narasi) ? req.body.narasi.slice(0, 50) : [];
    return { items: list.map((text) => parser.readListingFields_(String(text || "").slice(0, 20000))) };
  });

  app.post("/api/activity", {
    config: { rateLimit: { max: 50, timeWindow: "15 minutes", groupId: "activity-submit" } }
  }, async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return activity.submitDailyActivity(agentCode, body);
  });

  app.post("/api/activity/check", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return activity.checkDailyActivityDate(agentCode, body.tanggal);
  });

  app.post("/api/scores", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return activity.getMonthlyAgentScores(agentCode);
  });

  app.post("/api/history", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    // Adminkantor who use Log Harian see those logs as their history.
    const agent = await agents.requireAgent(agentCode);
    if (adminLog.usesLog(agent)) return adminLog.history(agent);
    return activity.getAgentMonthHistory(agentCode);
  });

  // ---- Pemilik (FEATURE_PEMILIK) ----

  app.post("/api/pemilik", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return owners.listForAgent(agentCode);
  });

  app.post("/api/pemilik/save", {
    config: { rateLimit: { max: 60, timeWindow: "10 minutes", groupId: "pemilik-save" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return owners.save(agentCode, req.body || {});
  });

  // ---- Leads (FEATURE_LEADS): each agent's own leads only ----

  const leadRoute = (url, fn, limit) => app.post(url, limit
    ? { config: { rateLimit: { max: limit, timeWindow: "10 minutes", groupId: "leads-write" } } }
    : {}, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {}, req.log);
  });
  leadRoute("/api/leads", (code) => leads.list(code));
  leadRoute("/api/leads/get", (code, body) => leads.get(code, body.id));
  leadRoute("/api/leads/save", (code, body, log) => leads.save(code, body, log), 120);
  leadRoute("/api/leads/hot", (code, body) => leads.setHot(code, body.id, body.hot), 120);
  leadRoute("/api/leads/status", (code, body) => leads.setStatus(code, body.id, body.status, body.alasan), 120);
  leadRoute("/api/leads/note", (code, body) => leads.addNote(code, body), 120);
  leadRoute("/api/leads/delete", (code, body) => leads.remove(code, body.id), 120);
  leadRoute("/api/leads/link", (code, body) => leads.link(code, body.id, body.fileId), 120);
  leadRoute("/api/leads/unlink", (code, body) => leads.unlink(code, body.id, body.fileId), 120);

  // ---- Favorit (FEATURE_FAVORIT): each agent's own list ----

  app.post("/api/favorit", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return favorites.list(agentCode);
  });
  app.post("/api/favorit/ids", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return favorites.ids(agentCode);
  });
  app.post("/api/favorit/set", {
    config: { rateLimit: { max: 200, timeWindow: "10 minutes", groupId: "favorit-write" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return favorites.set(agentCode, req.body || {});
  });

  // ---- Jadwal Survey (FEATURE_SURVEY): each agent's own appointments ----

  const surveyRoute = (url, fn, limit) => app.post(url, limit
    ? { config: { rateLimit: { max: limit, timeWindow: "10 minutes", groupId: "jadwal-write" } } }
    : {}, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {});
  });
  surveyRoute("/api/jadwal", (code) => surveys.list(code));
  surveyRoute("/api/jadwal/save", (code, body) => surveys.save(code, body), 120);
  surveyRoute("/api/jadwal/status", (code, body) => surveys.setStatus(code, body), 120);
  surveyRoute("/api/jadwal/delete", (code, body) => surveys.remove(code, body), 120);
  surveyRoute("/api/jadwal/listing-search", (code, body) => surveys.searchListings(code, body.q));

  // Google Calendar (FEATURE_SURVEY_CALENDAR). Connecting is a trip to
  // Google and back; the state cookie ties the answer to this browser and
  // this agent.
  app.get("/api/kalender/connect", {
    config: { rateLimit: { max: 30, timeWindow: "10 minutes", groupId: "kalender-connect" } }
  }, async (req, reply) => {
    credsOrThrow();
    const s = requireSession(req);
    const agent = await agents.requireAgent(s.agentCode);
    const state = crypto.randomBytes(16).toString("hex");
    const url = calendar.connectUrl(agent, state, s.email);
    setCookie(reply, req, "hepi_cal_state", state + "|" + String(s.agentCode).toUpperCase(), 600);
    return reply.redirect(url);
  });

  app.get("/auth/google/calendar/callback", {
    config: { rateLimit: { max: 60, timeWindow: "10 minutes", groupId: "kalender-callback" } }
  }, async (req, reply) => {
    const cookies = session.parseCookies(req.headers.cookie);
    const [storedState, storedCode] = String(cookies.hepi_cal_state || "").split("|");
    clearCookie(reply, req, "hepi_cal_state");
    const s = sessionFrom(req);
    const state = String(req.query.state || "");
    if (!s || !storedState || !session.timingSafeEqual(state, storedState)
      || String(s.agentCode).toUpperCase() !== storedCode) {
      return reply.redirect("/jadwal?kalender=gagal");
    }
    // The agent pressed Cancel on Google's page.
    if (req.query.error || !req.query.code) return reply.redirect("/jadwal?kalender=batal");
    try {
      await calendar.handleCallback(s.agentCode, String(req.query.code));
    } catch (err) {
      req.log.warn({ err: err && err.message }, "Google Calendar connect failed");
      return reply.redirect("/jadwal?kalender=" + (err && err.code === "noscope" ? "izin" : "gagal"));
    }
    return reply.redirect("/jadwal?kalender=ok");
  });

  app.post("/api/kalender/disconnect", async (req) => {
    const { agentCode } = requireSession(req);
    return calendar.disconnect(agentCode);
  });

  // ---- Log Harian (FEATURE_ADMIN_LOG) ----

  // Saran: the page (own saran; every saran for super codes) and sending
  // one with up to 5 photos.
  app.post("/api/saran", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return saran.list(agentCode);
  });

  app.post("/api/saran/submit", {
    config: { rateLimit: { max: 10, timeWindow: "15 minutes", groupId: "saran-upload" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const { fields, files } = await readMultipart(req);
    return supportDb.runOnce("saran", fields.requestId, agentCode, () => saran.submit(agentCode, fields, files));
  });

  app.post("/api/saran/status", {
    config: { rateLimit: { max: 100, timeWindow: "10 minutes", groupId: "saran-status" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return saran.setStatus(agentCode, req.body || {});
  });

  // ---- Pengumuman Kantor (FEATURE_PENGUMUMAN): super codes write ----

  app.post("/api/pengumuman", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return pengumuman.list(agentCode);
  });

  app.post("/api/pengumuman/readers", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return pengumuman.readers(agentCode, req.body || {});
  });

  // Sent from this page and from the pop-up on any other page.
  app.post("/api/pengumuman/read", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const result = await pengumuman.markRead(agentCode, req.body || {});
    pengingat.forgetBadges(agentCode);
    return result;
  });

  app.post("/api/pengumuman/save", {
    config: { rateLimit: { max: 20, timeWindow: "15 minutes", groupId: "pengumuman-save" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const { fields, files } = await readMultipart(req);
    const result = await supportDb.runOnce("pengumuman", fields.requestId, agentCode, () => pengumuman.save(agentCode, fields, files));
    pengingat.forgetBadges();
    return result;
  });

  app.post("/api/pengumuman/delete", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const result = await pengumuman.remove(agentCode, req.body || {});
    pengingat.forgetBadges();
    return result;
  });

  // ---- Peta (FEATURE_PETA): the listings themselves come from /api/listings ----

  app.get("/api/peta/areas", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return areaGeo.areas(agentCode);
  });

  app.post("/api/peta/point", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return areaGeo.savePoint(agentCode, req.body || {});
  });

  // ---- Dashboard (FEATURE_DASHBOARD): HPSAM and HPELS only ----

  app.get("/api/dashboard", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return dashboard.page(agentCode, req.log);
  });

  // ---- Pengingat (FEATURE_PENGINGAT): the agent's own open items ----

  app.get("/api/pengingat", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return pengingat.page(agentCode, req.log);
  });

  // ---- Kebutuhan Buyer (FEATURE_BUYER): each agent's own needs only ----

  const buyerRoute = (url, fn, limit) => app.post(url, limit
    ? { config: { rateLimit: { max: limit, timeWindow: "10 minutes", groupId: "kebutuhan-write" } } }
    : {}, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {});
  });
  buyerRoute("/api/kebutuhan", (code) => buyer.list(code));
  buyerRoute("/api/kebutuhan/get", (code, body) => buyer.get(code, body.id));
  buyerRoute("/api/kebutuhan/matches", (code, body) => buyer.matches(code, body.id));
  buyerRoute("/api/kebutuhan/save", (code, body) => buyer.save(code, body), 120);
  buyerRoute("/api/kebutuhan/status", (code, body) => buyer.setActive(code, body.id, body.aktif === true), 120);
  buyerRoute("/api/kebutuhan/extend", (code, body) => buyer.extend(code, body.id), 120);
  buyerRoute("/api/kebutuhan/delete", (code, body) => buyer.remove(code, body.id), 120);

  app.post("/api/log-harian", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return adminLog.getPage(agentCode, req.body || {});
  });

  app.post("/api/log-harian/submit", {
    config: { rateLimit: { max: 20, timeWindow: "15 minutes", groupId: "log-harian-submit" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return adminLog.submit(agentCode, req.body || {});
  });

  app.post("/api/log-harian/delete", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return adminLog.remove(agentCode, (req.body || {}).id);
  });

  app.post("/api/closings", {
    config: { rateLimit: { max: 20, timeWindow: "15 minutes", groupId: "closing-submit" } }
  }, async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return supportDb.runOnce("closings", body.requestId, agentCode, () => activity.submitClosings(agentCode, body));
  });

  // The value of each closing (FEATURE_CLOSING_NILAI).
  app.post("/api/closings/recent", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return closingValues.recent(agentCode);
  });
  app.post("/api/closings/nilai", {
    config: { rateLimit: { max: 120, timeWindow: "15 minutes", groupId: "closing-nilai" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return closingValues.save(agentCode, req.body || {});
  });

  // ---- Target (FEATURE_TARGET): each agent's own goal ----

  const goalRoute = (url, fn, limit) => app.post(url, limit
    ? { config: { rateLimit: { max: limit, timeWindow: "10 minutes", groupId: "target-write" } } }
    : {}, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {});
  });
  goalRoute("/api/target", (code, body) => goals.page(code, body));
  goalRoute("/api/target/kunci", (code, body) => goals.lock(code, body), 120);
  goalRoute("/api/target/ubah", (code, body) => goals.edit(code, body), 120);
  goalRoute("/api/target/hitung", (code, body) => goals.calculate(code, body), 120);
  goalRoute("/api/target/buka-kunci", (code, body) => goals.unlock(code, body), 120);

  // ---- Coach AI (FEATURE_COACH) ----

  // No limit for each agent on purpose: AI_DAILY_LIMIT is where one would go.
  // This one only stops a runaway script.
  const coachRoute = (url, fn) => app.post(url, {
    config: { rateLimit: { max: 600, timeWindow: "10 minutes", groupId: "coach" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {}, req.log);
  });
  coachRoute("/api/coach", (code) => coach.page(code));
  coachRoute("/api/coach/kirim", (code, body, log) => coach.send(code, body, log));
  coachRoute("/api/coach/wawancara", (code, body) => coach.interview(code, body));
  coachRoute("/api/coach/pakai", (code) => coach.accept(code));
  coachRoute("/api/coach/hapus", (code) => coach.clear(code));

  // ---- Isi filter dengan AI, on Cari Listing (FEATURE_FILTER_AI) ----

  app.post("/api/filter-ai", {
    config: { rateLimit: { max: 120, timeWindow: "10 minutes", groupId: "filter-ai" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return filterAi.fill(agentCode, req.body || {}, req.log);
  });

  // ---- More AI, each with its own switch. They fill in a form or give a list
  // to look at; nothing is saved here. ----

  const aiRoute = (url, fn) => app.post(url, {
    config: { rateLimit: { max: 120, timeWindow: "10 minutes", groupId: "ai" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return fn(agentCode, req.body || {}, req.log);
  });
  aiRoute("/api/leads/baca", pasteAi.lead);
  aiRoute("/api/jadwal/baca", pasteAi.survey);
  aiRoute("/api/form-listing/rapikan", listingAi.tidy);
  aiRoute("/api/revision/cek", revisionAi.check);
  aiRoute("/api/dashboard/ringkasan", dashboardAi.summary);

  app.post("/api/form-listing/submit", {
    config: { rateLimit: { max: 10, timeWindow: "15 minutes", groupId: "form-listing-upload" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const { fields, files } = await readMultipart(req);
    // Optional owner name and phone (FEATURE_PEMILIK), checked before the
    // photos go to Drive.
    const owner = owners.readOwnerFields(fields);
    return supportDb.runOnce("form-listing", fields.requestId, agentCode, async () => {
      const result = await formListing.submitOneForm(agentCode, fields, files);
      if (!owners.hasOwner(owner)) return result;
      try {
        const agent = await agents.requireAgent(agentCode);
        await owners.saveForNewForm(agent, result.fileId, owner);
        return result;
      } catch (err) {
        req.log.warn({ err }, "Owner of a new Form Listing could not be saved");
        return Object.assign({}, result, { ownerError: "Data pemilik belum tersimpan. Isi lagi di menu Pemilik." });
      }
    });
  });

  app.post("/api/form-listing/mine", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const result = await formListing.listForAgent(agentCode);
    await owners.attachToForms(agentCode, result.rows).catch((err) => {
      req.log.warn({ err }, "Owners for Tambah Listing could not be read");
    });
    return result;
  });

  app.post("/api/form-listing/queue", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return formListing.listForAdmin(agentCode);
  });

  app.post("/api/form-listing/feedback", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return formListing.giveFeedback(agentCode, body.fileId, body.feedback);
  });

  app.post("/api/form-listing/done", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return formListing.markDone(agentCode, body.fileId);
  });

  app.post("/api/form-listing/edit", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const { fields, files } = await readMultipart(req);
    return formListing.editSubmission(agentCode, fields.fileId, fields, files);
  });

  function parsePerubahan(raw) {
    try {
      const parsed = JSON.parse(raw || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  app.post("/api/revision/submit", {
    config: { rateLimit: { max: 10, timeWindow: "15 minutes", groupId: "revision-upload" } }
  }, async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const { fields, files } = await readMultipart(req);
    return supportDb.runOnce("revision", fields.requestId, agentCode, () => revision.submitRevision(
      agentCode,
      fields.targetFileId,
      parsePerubahan(fields.perubahan),
      fields.catatan,
      files,
      fields.narasi,
      fields.revisionId,
      { removePhoto: String(fields.hapusFoto || "") === "1" }
    ));
  });

  app.post("/api/revision/mine", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return revision.listForAgent(agentCode);
  });

  // The reference photos of one request, for its 📷 (Revisi Listing,
  // Review Revisi, Revisi Lagi). The request's agent or a listing editor.
  app.post("/api/revision/photos", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return revision.photosFor(agentCode, (req.body || {}).revisionId);
  });

  app.post("/api/revision/queue", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return revision.listForAdmin(agentCode);
  });

  app.post("/api/revision/feedback", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return revision.giveFeedback(agentCode, body.revisionId, body.feedback);
  });

  app.post("/api/revision/cancel", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return revision.cancelRevision(agentCode, body.revisionId, body.reason);
  });

  // Review Revisi editor text with the agent's requested changes written in.
  app.get("/api/revision/draft/:revisionId", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return revision.getReviewDraft(agentCode, req.params.revisionId);
  });

  app.post("/api/revision/apply", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    await agents.requireListingEditor(agentCode);
    const { fields, files } = await readMultipart(req);
    return revision.applyRevision(
      agentCode,
      fields.revisionId,
      parsePerubahan(fields.perubahan),
      files,
      fields.narasi
    );
  });

  app.get("/api/review/counts", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return review.queueCounts(agentCode);
  });

  app.post("/api/review/today", async (req) => {
    credsOrThrow();
    requireSession(req);
    return review.listToday();
  });

  app.post("/api/listings/reparse", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return listings.reparseListing(agentCode, body.fileId);
  });

  app.post("/api/listings/reparse-all", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const agent = await agents.requireAgent(agentCode);
    if (!agents.isListingEditor(agent)) throw new Error("Hanya admin atau adminkantor yang bisa akses.");
    const zeroPriceJob = importer.getImportStatus().zeroPriceReparse;
    if (zeroPriceJob && zeroPriceJob.running) {
      const error = new Error("Reparse harga 0 sedang berjalan.");
      error.statusCode = 409;
      throw error;
    }
    // Start the same full importer used for a parser migration, but return
    // immediately so the browser can keep showing the queue in the monitor.
    importer.runImport(true, req.log).catch((error) => {
      req.log.error({ err: error.message || String(error) }, "reparse-all failed");
    });
    return { ok: true, started: true };
  });

  app.post("/api/listings/reparse-zero-prices", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const agent = await agents.requireAgent(agentCode);
    if (!agents.isListingEditor(agent)) throw new Error("Hanya admin atau adminkantor yang bisa akses.");
    const result = importer.startZeroPriceReparse(agentCode, req.log);
    if (!result.started) {
      const error = new Error(result.reason || "Reparse tidak dapat dimulai.");
      error.statusCode = 409;
      throw error;
    }
    return result;
  });

  app.get("/api/import/status", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const agent = await agents.requireAgent(agentCode);
    if (!agents.isListingEditor(agent)) throw new Error("Hanya admin atau adminkantor yang bisa akses.");
    return importer.getImportStatus();
  });

  app.get("/api/import/audit", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const agent = await agents.requireAgent(agentCode);
    if (!agents.isListingEditor(agent)) throw new Error("Hanya admin atau adminkantor yang bisa akses.");
    return importer.auditImport();
  });

  app.post("/api/listings/reassign-agent", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return listings.reassignAgent(agentCode, body.fileId, body.newKodeAgen);
  });

  app.post("/api/listings/delete", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    const result = await listings.deleteListing(agentCode, body.fileId);
    await owners.forgetListing(String(body.fileId || "").trim()).catch((err) => {
      req.log.warn({ err }, "Owner of a deleted listing could not be removed");
    });
    await leads.forgetListing(String(body.fileId || "").trim()).catch((err) => {
      req.log.warn({ err }, "Lead links to a deleted listing could not be removed");
    });
    await rentals.forgetListing(String(body.fileId || "").trim()).catch((err) => {
      req.log.warn({ err }, "Lease of a deleted listing could not be removed");
    });
    await favorites.forgetListing(String(body.fileId || "").trim()).catch((err) => {
      req.log.warn({ err }, "Favorites of a deleted listing could not be removed");
    });
    return result;
  });

  app.get("/api/push/vapid-public-key", async () => {
    return { key: push.hasVapid() ? push.vapidPublicKey : "" };
  });

  app.post("/api/push/subscribe", async (req) => {
    credsOrThrow();
    const body = req.body || {};
    const { agentCode } = requireSession(req);
    return push.saveSubscription(agentCode, body.subscription, req.headers["user-agent"]);
  });

  app.get("/api/notifications", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    return { notifications: await notifications.listForAgent(agentCode) };
  });

  app.post("/api/notifications/clear", async (req) => {
    credsOrThrow();
    const { agentCode } = requireSession(req);
    const body = req.body || {};
    return notifications.clear(agentCode, body.all ? "" : body.id);
  });

  app.get("/api/cron/import", {
    config: { rateLimit: { max: 5, timeWindow: "10 minutes", groupId: "cron-import" } }
  }, async (req, reply) => {
    const token = String(req.headers["x-cron-token"] || req.query.token || "");
    const secret = String(process.env.CRON_SECRET || "");
    if (!secret || !timingSafeStringEqual(token, secret)) {
      return reply.status(401).send({ error: "Unauthorized" });
    }
    // Still accepted so an older cron line keeps working, but a token in
    // the URL ends up in server access logs: the X-Cron-Token header
    // (see README) is the safe way.
    if (!req.headers["x-cron-token"] && !cronQueryTokenWarned) {
      cronQueryTokenWarned = true;
      req.log.warn("Cron token sent in the URL; use the X-Cron-Token header instead (see README).");
    }
    credsOrThrow();
    const force = String(req.query.force || "") === "1";
    let reminderResult;
    try {
      reminderResult = await activityReminder.handleCron(new Date());
    } catch (err) {
      req.log.error({ err }, "Daily activity reminder failed");
      reminderResult = { ok: false, error: "Daily activity reminder failed" };
    }
    // Log Harian (16:45 / Saturday 14:45), the 08:00 Leads follow-up
    // reminder (each once a day per person), Jadwal Survey reminders,
    // Google Calendar changes that are still waiting, leases (TERSEWA)
    // about to end and the Monday summary for HPSAM and HPELS.
    const workReminders = {};
    for (const [name, job] of [
      ["logHarian", adminLog.handleReminderCron],
      ["leads", leads.handleReminderCron],
      ["survey", surveys.handleReminderCron],
      ["surveyCalendar", calendar.handleRetryCron],
      ["tersewa", rentals.handleReminderCron],
      ["ringkasan", dashboard.handleWeeklyCron]
    ]) {
      try {
        workReminders[name] = await job(new Date());
      } catch (err) {
        req.log.error({ err }, name + " reminder failed");
        workReminders[name] = { ok: false, error: name + " reminder failed" };
      }
    }
    let cleanupResult;
    try {
      cleanupResult = await appMaintenance.handleCron(new Date(), req.log);
    } catch (err) {
      req.log.error({ err }, "Database cleanup failed");
      cleanupResult = { ok: false, error: "Database cleanup failed" };
    }
    let driveSyncResult;
    try {
      driveSyncResult = await formListingDrive.handleCron(new Date(), req.log);
    } catch (err) {
      req.log.error({ err }, "Form Listing Drive sync failed");
      driveSyncResult = { ok: false, error: "Form Listing Drive sync failed" };
    }
    // A failing import (Drive down, for example) must not stop the sheet
    // backup below.
    let importResult;
    try {
      importResult = force
        ? await importer.runImport(true, req.log)
        : await importer.handleCron(req.log);
    } catch (err) {
      req.log.error({ err }, "Listing import failed");
      importResult = { ok: false, error: "Listing import failed" };
    }
    // Kebutuhan Buyer: listings that started to match a buyer's need since
    // the last run (after the import, so new listings are already in).
    let buyerMatchResult;
    try {
      buyerMatchResult = await buyer.handleMatchCron(new Date());
    } catch (err) {
      req.log.error({ err }, "Kebutuhan Buyer matching failed");
      buyerMatchResult = { ok: false, error: "Kebutuhan Buyer matching failed" };
    }
    // Peta: keeps the slow lookup of area texts without a point going.
    let areaPoints;
    try {
      areaPoints = await areaGeo.handleCron(req.log);
    } catch (err) {
      req.log.error({ err }, "Area geocoding failed");
      areaPoints = { ok: false, error: "Area geocoding failed" };
    }
    // Data Properti sheet as a backup copy of MySQL (LISTING_STORAGE=mysql).
    let listingSheetBackup;
    try {
      listingSheetBackup = await listingMirror.syncIfChanged(req.log);
    } catch (err) {
      req.log.error({ err }, "Data Properti sheet backup failed");
      listingSheetBackup = { ok: false, error: "Data Properti sheet backup failed" };
    }
    return Object.assign({}, importResult, {
      activityReminder: reminderResult,
      workReminders,
      databaseCleanup: cleanupResult,
      formListingDriveSync: driveSyncResult,
      buyerMatches: buyerMatchResult,
      areaPoints,
      listingSheetBackup
    });
  });

  app.post("/api/cron/activity-backup", {
    config: { rateLimit: { max: 2, timeWindow: "1 hour", groupId: "activity-backup" } }
  }, async (req, reply) => {
    const token = String(req.headers["x-cron-token"] || "");
    const secret = String(process.env.CRON_SECRET || "");
    if (!secret || !timingSafeStringEqual(token, secret)) {
      return reply.status(401).send({ error: "Unauthorized" });
    }
    if (!hasCredentials()) {
      return reply.status(503).send({ error: "Google Drive backup is not configured." });
    }
    if (!activityDb.enabled() && !appDb.enabled() && !propertyStore.enabled()) {
      return reply.status(409).send({ error: "None of the data storages is using MySQL." });
    }
    const result = await activityBackup.createDriveBackup();
    // Rotation runs only after a successful upload and never fails the
    // backup itself; its outcome is reported next to the backup result.
    let rotation;
    try {
      rotation = await activityBackup.pruneOldBackups(result.fileId);
    } catch (err) {
      req.log.error({ err }, "backup rotation failed");
      rotation = { error: err && err.message ? err.message : String(err) };
    }
    return { ok: true, backup: result, rotation };
  });

  return app;
}

function listenOptions() {
  const raw = process.env.PORT;
  const host = process.env.HOST || "127.0.0.1";

  // CloudLinux Passenger (rare on Niagahoster; they use LiteSpeed lsnode)
  if (typeof PhusionPassenger !== "undefined") {
    PhusionPassenger.configure({ autoInstall: false });
    return { path: "passenger" };
  }

  // LiteSpeed sets PORT to a unix socket path, not a number
  if (raw && String(raw).startsWith("/")) {
    return { path: String(raw) };
  }

  const port = Number(raw);
  return {
    port: Number.isFinite(port) && port > 0 ? port : 3000,
    host
  };
}

async function start() {
  const app = await build();
  try {
    await app.listen(listenOptions());
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// LiteSpeed loads this file via require() from lsnode.js, so require.main
// is NOT this module. Always start.
start();

module.exports = { build };
