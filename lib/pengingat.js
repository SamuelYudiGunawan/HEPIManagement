"use strict";

// Pengingat: what is still waiting for this agent, collected from the other
// features each time the page opens. Nothing is stored here and nothing can
// be typed in: an item is gone once the thing itself is done (an announcement
// with a last day stays until that day, read or not). Every source
// checks the agent and its own feature switch, so leads, surveys and buyer
// needs are only ever the agent's own.
//
// The same module answers the small request behind the menu badges, with a
// short cache per agent (every page asks for it).

const access = require("./access");
const activity = require("./activity");
const adminLog = require("./adminLog");
const agents = require("./agents");
const attendance = require("./attendance");
const buyer = require("./buyer");
const dates = require("./dates");
const extraDb = require("./extraDb");
const leads = require("./leads");
const pengumuman = require("./pengumuman");
const rentals = require("./rentals");
const review = require("./review");
const surveys = require("./surveys");

const NEED_ENDS_DAYS = 14;
const DAY_MS = 24 * 3600 * 1000;
// A cancelled revision has nothing left to do, so it only stays this long.
const CANCELLED_DAYS = 7;
const BADGE_TTL_MS = 60 * 1000;

const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function canUse(agent) {
  return access.featuresFor(agent).pengingat === true;
}

function daysBetween(fromKey, toKey) {
  return Math.round((Date.parse(toKey + "T00:00:00Z") - Date.parse(fromKey + "T00:00:00Z")) / DAY_MS);
}

function clip(value, max) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 3) + "..." : text;
}

// "Terlambat 3 hari", "Hari ini", "Besok", "Kamis, 31 Desember 2026"
function whenText(today, key) {
  const days = daysBetween(today, key);
  if (days < 0) return "Terlambat " + -days + " hari";
  if (days === 0) return "Hari ini";
  if (days === 1) return "Besok";
  return HARI[new Date(key + "T00:00:00Z").getUTCDay()] + ", " + dates.longDay(key);
}

// telat, hari-ini, minggu-ini (the next 7 days) or nanti. Only leases and
// buyer needs can be further away than a week.
function groupFor(today, key) {
  const days = daysBetween(today, key);
  return days < 0 ? "telat" : days === 0 ? "hari-ini" : days <= 7 ? "minggu-ini" : "nanti";
}

// Each source gives items: { kind, title, text, url, date, time?, quiet? }. The
// date decides the group and the order; a quiet item has nothing left to do and
// is not counted in the badge.
const SOURCES = [
  async function pengumumanItems(ctx) {
    return (await pengumuman.currentFor(ctx.agent, ctx.today)).map((p) => {
      const until = p.sampai ? "Berlaku sampai: " + whenText(ctx.today, p.sampai) : "";
      return {
        kind: "pengumuman",
        title: (p.penting ? "Pengumuman penting: " : "Pengumuman: ") + p.judul,
        text: [p.unread ? "Belum dibaca" : "", until].filter(Boolean).join(" · "),
        url: "/pengumuman#p" + p.id,
        date: p.unread ? ctx.today : p.sampai,
        quiet: !p.unread
      };
    });
  },
  async function absenItems(ctx) {
    const until = ctx.hasPage("/absen") ? await attendance.openUntil(ctx.agent, ctx.now) : "";
    if (!until) return [];
    return [{ kind: "absen", title: "Absen meeting", text: "Dibuka sampai jam " + until + ", absen dari kantor", url: "/absen", date: ctx.today }];
  },
  async function leadItems(ctx) {
    return (await leads.dueFor(ctx.agent, ctx.today)).map((l) => ({
      kind: "lead",
      title: "Follow-up " + l.nama,
      text: whenText(ctx.today, l.tanggal) + " · " + l.status,
      url: "/leads#lead/" + l.id,
      date: l.tanggal
    }));
  },
  async function surveyItems(ctx) {
    return (await surveys.plannedFor(ctx.agent, ctx.today, dates.addDays(ctx.today, 1))).map((s) => ({
      kind: "survey",
      title: "Survey" + (s.klien ? " " + s.klien : ""),
      text: [whenText(ctx.today, s.tanggal) + " jam " + s.jam, s.listing && s.listing.area ? s.listing.area : s.lokasi].filter(Boolean).join(" · "),
      url: "/jadwal#s" + s.id,
      date: s.tanggal,
      time: s.jam
    }));
  },
  async function needItems(ctx) {
    const items = [];
    (await buyer.attentionFor(ctx.agent, ctx.now, NEED_ENDS_DAYS)).forEach((need) => {
      const nama = need.nama || "buyer";
      if (need.baru) {
        items.push({
          kind: "cocok", title: need.baru + " listing baru cocok", text: "Untuk " + nama, url: "/?kebutuhan=" + need.id, date: ctx.today
        });
      }
      const ends = dates.ymd(new Date(need.expiresAt));
      if (Date.parse(need.expiresAt) <= ctx.now.getTime() + NEED_ENDS_DAYS * DAY_MS) {
        items.push({
          kind: "kebutuhan", title: "Kebutuhan " + nama + " hampir habis", text: "Habis: " + whenText(ctx.today, ends) + ". Perpanjang kalau masih cari.",
          url: "/kebutuhan#k" + need.id, date: ends
        });
      }
    });
    return items;
  },
  async function answeredItems(ctx) {
    if (!ctx.hasPage("/form-listing") && !ctx.hasPage("/revisi-listing")) return [];
    const found = await review.answeredFor(codeOf(ctx.agent), new Date(ctx.now.getTime() - CANCELLED_DAYS * DAY_MS));
    return found.forms.map((f) => ({
      kind: "form",
      title: "Form Listing dapat feedback",
      text: [f.judul, clip(f.feedback, 90)].filter(Boolean).join(": "),
      url: "/form-listing",
      date: ctx.today
    })).concat(found.revisions.map((r) => ({
      kind: "revisi",
      title: r.status === "revisi" ? "Revisi dapat feedback" : "Revisi dibatalkan",
      text: [clip(r.namaListing, 60), clip(r.feedback, 90)].filter(Boolean).join(": "),
      url: "/revisi-listing",
      date: ctx.today
    })));
  },
  async function activityItems(ctx) {
    if (!ctx.hasPage("/activity") || !activity.isScoredAgent(ctx.agent)) return [];
    if ((await activity.checkDailyActivityDate(ctx.agent.kode, ctx.today)).filled) return [];
    return [{ kind: "aktivitas", title: "Isi Aktivitas hari ini", text: "Belum diisi", url: "/activity", date: ctx.today, time: "23:59" }];
  },
  async function logItems(ctx) {
    if (!(await adminLog.needsLogToday(ctx.agent, ctx.now))) return [];
    return [{ kind: "log", title: "Isi Log Harian hari ini", text: "Belum diisi", url: "/log-harian", date: ctx.today, time: "23:59" }];
  },
  async function queueItems(ctx) {
    if (ctx.role !== "adminkantor") return [];
    const n = await review.queueCounts(ctx.agent.kode);
    return [
      n.forms ? { kind: "review", title: n.forms + " Form Listing menunggu review", text: "Review Form", url: "/form-listing-review", date: ctx.today } : null,
      n.revisions ? { kind: "review", title: n.revisions + " Revisi menunggu review", text: "Review Revisi", url: "/revisi-review", date: ctx.today } : null
    ].filter(Boolean);
  },
  async function leaseItems(ctx) {
    return (await rentals.endingFor(ctx.agent, ctx.today)).map((r) => ({
      kind: "sewa",
      title: (r.endDate <= ctx.today ? "Masa sewa habis: " : "Sewa hampir habis: ") + r.name,
      text: (r.endDate < ctx.today ? "Berakhir " + dates.longDay(r.endDate) : "Berakhir: " + whenText(ctx.today, r.endDate)) + ". Perpanjang atau Cancel Sewa?"
        + (r.penyewa ? " Penyewa: " + r.penyewa + "." : ""),
      url: r.url,
      date: r.endDate
    }));
  }
];

function contextFor(agent, now) {
  let unread = null;
  const nav = access.navFor(agent);
  return {
    agent,
    now,
    today: dates.ymd(now),
    role: nav.role,
    hasPage: (page) => nav.pages.indexOf(page) >= 0,
    unread: () => (unread = unread || pengumuman.unreadFor(agent))
  };
}

// One source that cannot be read (Google Sheets down, for example) must not
// hide the rest.
async function collect(ctx, log) {
  let partial = false;
  const lists = await Promise.all(SOURCES.map((source) => source(ctx).catch((err) => {
    partial = true;
    if (log) log.warn({ err }, "Pengingat: " + source.name + " failed");
    return [];
  })));
  const items = [].concat(...lists).map((item, i) => Object.assign(item, { group: groupFor(ctx.today, item.date), order: i }));
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
    || String(a.time || "").localeCompare(String(b.time || "")) || a.order - b.order);
  return { items: items.map(({ order, time, date, ...item }) => item), partial };
}

// What the badge counts: everything up to the end of this week. The monthly
// target and leases that end months from now are shown, but would otherwise
// keep the badge on all the time.
function badgeCount(items) {
  return items.filter((item) => item.group !== "nanti" && !item.quiet).length;
}

async function monthTarget(ctx) {
  if (!ctx.hasPage("/activity") || !activity.isScoredAgent(ctx.agent)) return null;
  const history = await activity.getAgentMonthHistory(ctx.agent.kode, 1);
  const month = history.months[history.months.length - 1];
  return Object.assign({ bulan: month.bulan }, month.progress);
}

async function page(agentCode, log) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  const ctx = contextFor(agent, new Date());
  const [found, target] = await Promise.all([
    collect(ctx, log),
    monthTarget(ctx).catch(() => null)
  ]);
  // The page has just counted everything, so the badge can use it.
  if (!found.partial) await remember(ctx, badgeCount(found.items));
  return { items: found.items, partial: found.partial, target, badge: badgeCount(found.items) };
}

// ---- menu badges ----

const badgeCache = new Map();

async function badgeInfo(ctx, count) {
  const unread = await ctx.unread();
  return {
    pengingat: count,
    pengumuman: unread.length,
    // For the pop-up (static/js/hepi-announce.js).
    penting: unread.filter((p) => p.penting).slice(0, pengumuman.POPUP_LIMIT)
  };
}

async function remember(ctx, count) {
  const info = await badgeInfo(ctx, count);
  badgeCache.set(codeOf(ctx.agent), { at: Date.now(), value: Promise.resolve(info) });
  return info;
}

async function computeBadges(agentCode, log) {
  const agent = await agents.requireAgent(agentCode);
  const ctx = contextFor(agent, new Date());
  const count = canUse(agent) ? badgeCount((await collect(ctx, log)).items) : 0;
  return badgeInfo(ctx, count);
}

// Asked for by every page, so it is computed at most once a minute per agent
// (and once for requests that arrive together).
function badges(agentCode, log) {
  const kode = String(agentCode || "").toUpperCase().trim();
  if (!extraDb.enabled()) return Promise.resolve({ pengingat: 0, pengumuman: 0, penting: [] });
  const hit = badgeCache.get(kode);
  if (hit && Date.now() - hit.at < BADGE_TTL_MS) return hit.value;
  const entry = { at: Date.now(), value: computeBadges(kode, log) };
  badgeCache.set(kode, entry);
  entry.value.catch(() => { if (badgeCache.get(kode) === entry) badgeCache.delete(kode); });
  return entry.value;
}

// After reading or changing announcements the next badge must be fresh.
function forgetBadges(agentCode) {
  if (agentCode) badgeCache.delete(String(agentCode).toUpperCase().trim());
  else badgeCache.clear();
}

module.exports = { page, badges, forgetBadges };
