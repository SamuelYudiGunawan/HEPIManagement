"use strict";

// "Ringkasan AI" on the Dashboard (FEATURE_RINGKASAN_AI), HPSAM and HPELS only:
// one month in a few sentences. The AI gets the numbers of dashboard.page, with
// "Agen 1" in place of names and codes; names come back here. A sentence with a
// number that is not in those numbers is left out. The same numbers are not
// asked twice.

const crypto = require("node:crypto");
const access = require("./access");
const agents = require("./agents");
const claude = require("./claudeClient");
const dashboard = require("./dashboard");
const dates = require("./dates");
const usage = require("./aiUsage");
const { numbersIn, hasStrangeNumber } = require("./aiCheck");

const MAX_CACHE = 30;
const LATE_DAYS = 3;
const cache = new Map();

const SYSTEM = [
  "Kamu membantu pimpinan kantor properti membaca dashboard bulanan. Kamu mendapat angka yang sudah dihitung.",
  "Tulis 3 sampai 5 poin dalam bahasa Indonesia yang sederhana, masing-masing satu atau dua kalimat pendek, yang paling penting lebih dulu: apa yang membaik, apa yang perlu perhatian, dan siapa yang perlu dibantu.",
  "Poin terakhir berisi satu saran tindakan untuk minggu ini, dengan alasannya.",
  "Pakai hanya angka yang tertulis, persis seperti tertulis. Jangan menghitung sendiri, jangan menulis persentase, dan jangan menebak penyebab seolah-olah fakta. Sebut agen dengan \"Agen\" dan nomornya.",
  "Kalau bulannya masih berjalan, bandingkan hanya dengan angka \"tanggal yang sama bulan lalu\"."
].join("\n");
const SCHEMA = {
  type: "object", properties: { poin: { type: "array", items: { type: "string" } } }, required: ["poin"], additionalProperties: false
};

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

// The numbers of month `at` as text, and who each "Agen N" is.
function facts(D, at) {
  const month = D.months[at], prev = D.months[at - 1], running = at === D.months.length - 1;
  const names = [], numberOf = new Map();
  const who = (kode, nama) => {
    if (!numberOf.has(kode)) { names.push(nama || D.names[kode] || kode); numberOf.set(kode, names.length); }
    return "Agen " + numberOf.get(kode);
  };
  const leadsIn = (key, column) => (D.leads ? D.leads.rows.filter((r) => r[1] === key).reduce((n, r) => n + r[column], 0) : null);
  const lines = ["Bulan: " + month.label + (running ? " (masih berjalan, sampai " + dates.longDay(D.today) + ")" : " (sudah selesai)")];
  // With the change worked out, so the AI has nothing to calculate.
  const compare = (label, now, before, note) => {
    if (now == null) return;
    const diff = before == null ? null : now - before;
    lines.push("- " + label + ": " + now + (diff == null ? "" : ", " + note + " " + before + (diff > 0 ? " (naik " + diff + ")" : diff < 0 ? " (turun " + -diff + ")" : " (sama)")));
  };
  const same = "tanggal yang sama bulan lalu", last = "bulan sebelumnya";
  const note = running ? same : last;
  compare("Listing baru", month.listing.baru, running ? D.same.listing.baru : prev.listing.baru, note);
  compare("Listing SOLD", month.listing.sold, running ? D.same.listing.sold : prev.listing.sold, note);
  compare("Listing tersewa", month.listing.tersewa, running ? D.same.listing.tersewa : prev.listing.tersewa, note);
  compare("Listing aktif", month.listing.aktif, prev.listing.aktif, "akhir bulan sebelumnya");
  compare("Closing", month.totals.closing, running ? D.same.totals.closing : prev.totals.closing, note);
  compare("Leads masuk", leadsIn(month.key, 4), running ? leadsIn(D.sameDay.slice(0, 7), 5) : leadsIn(prev.key, 4), note);
  compare("Agen lulus target", month.lulus, running ? D.same.lulus : prev.lulus, note);
  compare("Jumlah agen", month.agents.length, null);
  // These have no number for the same days of last month.
  [["Survei", "survey"], ["Konten", "konten"], ["Posting", "posting"]].forEach(([label, key]) => compare(label, month.totals[key], running ? null : prev.totals[key], last));
  const ranked = month.agents.slice().sort((a, b) => b.skor - a.skor);
  if (ranked.length) {
    lines.push("", "Skor tertinggi:");
    ranked.slice(0, 3).forEach((a) => lines.push("- " + who(a.kode, a.nama) + ": skor " + a.skor + ", listing " + a.listing + ", survei " + a.survey + ", closing " + a.closing));
    const behind = ranked.slice(3).filter((a) => !a.lulus).reverse().slice(0, 5);
    if (behind.length) {
      lines.push("", "Skor terendah yang belum lulus target:");
      behind.forEach((a) => lines.push("- " + who(a.kode, a.nama) + ": skor " + a.skor + (a.kurang ? ", kurang " + (a.kurang.listing || 0) + " listing dan " + (a.kurang.posting || 0) + " posting" : "")));
    }
  }
  if (running) {
    const days = (key) => Math.round((Date.parse(D.today) - Date.parse(key)) / 86400000);
    const late = Object.keys(D.lastFilled).filter((kode) => !D.lastFilled[kode] || days(D.lastFilled[kode]) > LATE_DAYS);
    lines.push("", "Belum isi aktivitas lebih dari " + LATE_DAYS + " hari: " + late.length + " agen" + (late.length ? " (" + late.slice(0, 8).map((kode) => who(kode)).join(", ") + (late.length > 8 ? ", dan lainnya" : "") + ")" : ""));
    lines.push("Antrean review sekarang: " + D.review.form.waiting + " form listing, " + D.review.revisi.waiting + " revisi");
  }
  return { text: lines.join("\n"), names };
}

// Without the points that have a number of their own, and with the names back.
function readPoints(data, text, names) {
  const numbers = numbersIn(text);
  // With a capital, as it was told: "jumlah agen 12" is a count.
  const agentRe = /\bAgen (\d+)\b/g;
  return (Array.isArray(data && data.poin) ? data.poin : []).map((p) => String(p).replace(/\s+/g, " ").trim())
    .filter((p) => p && !/%|persen/i.test(p) && !hasStrangeNumber(p.replace(agentRe, ""), numbers))
    .filter((p) => Array.from(p.matchAll(agentRe)).every((m) => names[Number(m[1]) - 1]))
    .slice(0, 6)
    .map((p) => p.replace(agentRe, (all, n) => names[Number(n) - 1] || all).slice(0, 500));
}

// body: { bulan: "2027-01" }
async function summary(agentCode, body, log) {
  const agent = await agents.requireAgent(agentCode);
  if (access.featuresFor(agent).ringkasanAi !== true || !agents.isSuper(agent)) throw httpError(403, "Ringkasan AI tidak tersedia untuk akun kamu.");
  const D = await dashboard.page(agentCode, log);
  const at = D.months.findIndex((m) => m.key === String((body && body.bulan) || ""));
  // Month 0 is only there to compare with.
  if (at < 1) throw httpError(400, "Bulan tidak valid.");
  const { text, names } = facts(D, at);
  const key = crypto.createHash("sha256").update(text + "\n" + names.join("\n")).digest("hex");
  if (cache.has(key)) return { bulan: D.months[at].key, poin: cache.get(key) };
  const { data } = await usage.run(String(agent.kode || "").toUpperCase().trim(), "ringkasan", log, (meter) => claude.ask({
    system: SYSTEM, messages: [{ role: "user", content: text }], schema: SCHEMA, effort: "medium", timeoutMs: 40000, onUsage: meter.onUsage
  }, log));
  const poin = readPoints(data, text, names);
  if (!poin.length) throw httpError(409, "AI belum bisa membuat ringkasan yang cocok dengan angkanya. Coba lagi.");
  cache.set(key, poin);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  return { bulan: D.months[at].key, poin };
}

module.exports = { summary, facts, readPoints };
