"use strict";

// The arithmetic of Target (lib/goals.js), without database or clock, so it
// can be tested on its own (test/goalMath.test.js).
//
// A year is a list of months: { bulan, nilai, lead, survey, listing, closing }.
// Only months are stored; a quarter or the year is always the sum of its
// months. nilai (rupiah) adds up to the locked total, whatever is changed.
// The other four are whole numbers, or null while nothing is set.

const COUNTS = ["lead", "survey", "listing", "closing"];
const DAY_MS = 24 * 3600 * 1000;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function sumOf(list) {
  return list.reduce((total, value) => total + value, 0);
}

// Whole numbers that follow the weights and add up to exactly `total`.
function splitWhole(total, weights) {
  const all = sumOf(weights);
  const use = all > 0 ? weights : weights.map(() => 1);
  const whole = sumOf(use);
  let given = 0, seen = 0;
  // Cut at the running share, so rounding never adds up to a visible error.
  return use.map((weight) => {
    seen += weight;
    const until = Math.round(total * (seen / whole));
    const part = until - given;
    given = until;
    return part;
  });
}

function requireOpen(months, period, openFrom) {
  const open = months.filter((m) => period.indexOf(m.bulan) >= 0 && m.bulan >= openFrom);
  if (!open.length) throw httpError(400, "Periode ini sudah lewat, jadi targetnya tidak bisa diubah.");
  return open;
}

// Gives the open months of a period a new total. What they gain or lose goes
// to the months after them (or, at the end of the year, to earlier months
// that are still open), so the year keeps its total.
function moveNilai(months, period, value, openFrom) {
  const open = requireOpen(months, period, openFrom);
  const gone = sumOf(months.filter((m) => period.indexOf(m.bulan) >= 0 && m.bulan < openFrom).map((m) => m.nilai));
  const wanted = value - gone;
  if (wanted < 0) throw httpError(400, "Bulan yang sudah lewat di periode ini targetnya sudah lebih besar dari angka itu.");
  const result = new Map(months.map((m) => [m.bulan, m.nilai]));
  const before = sumOf(open.map((m) => m.nilai));
  const last = Math.max(...open.map((m) => m.bulan));
  const rest = months.filter((m) => m.bulan >= openFrom && open.indexOf(m) < 0);
  const after = rest.filter((m) => m.bulan > last);
  if (wanted !== before) {
    if (!rest.length) throw httpError(400, "Total setahun terkunci, dan tidak ada bulan lain yang bisa menampung selisihnya.");
    const needed = wanted - before;
    const room = (list) => sumOf(list.map((m) => m.nilai));
    const takers = after.length && room(after) >= needed ? after : rest;
    const left = room(takers) - needed;
    if (left < 0) throw httpError(400, "Angka itu melebihi total setahun yang sudah dikunci.");
    splitWhole(left, takers.map((m) => m.nilai)).forEach((part, i) => result.set(takers[i].bulan, part));
    splitWhole(wanted, open.map((m) => m.nilai)).forEach((part, i) => result.set(open[i].bulan, part));
  }
  return months.map((m) => Object.assign({}, m, { nilai: result.get(m.bulan) }));
}

// Gives a period a new total of one of the counts.
function spreadCount(months, key, period, value, openFrom) {
  const open = requireOpen(months, period, openFrom);
  const gone = sumOf(months.filter((m) => period.indexOf(m.bulan) >= 0 && m.bulan < openFrom).map((m) => m[key] || 0));
  if (value < gone) throw httpError(400, "Bulan yang sudah lewat di periode ini targetnya sudah lebih besar dari angka itu.");
  const parts = splitWhole(value - gone, open.map((m) => m[key] || 0));
  return months.map((m) => {
    const i = open.indexOf(m);
    return i < 0 ? Object.assign({}, m) : Object.assign({}, m, { [key]: parts[i] });
  });
}

// From the value back to closings, surveys and leads, for the months that are
// still open. Every step is rounded up: a part of a closing does not exist.
function derive(months, answers, openFrom) {
  const open = months.filter((m) => m.bulan >= openFrom);
  const nilai = open.map((m) => m.nilai);
  const closing = Math.ceil(sumOf(nilai) / answers.rataNilai);
  const survey = Math.ceil(closing * answers.surveiPerClosing);
  const lead = Math.ceil(survey * 10 / answers.surveiPer10Lead);
  const parts = {
    closing: splitWhole(closing, nilai),
    survey: splitWhole(survey, nilai),
    lead: splitWhole(lead, nilai),
    listing: open.map(() => answers.listingPerBulan)
  };
  return months.map((m) => {
    const i = open.indexOf(m);
    if (i < 0) return Object.assign({}, m);
    const out = Object.assign({}, m);
    COUNTS.forEach((key) => { out[key] = parts[key][i]; });
    return out;
  });
}

function daysFrom(a, b) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY_MS);
}

// One target against what was done. perMinggu: what is left, spread over the
// weeks that are left (today counts); in the last week it is simply all of it.
// null: nothing to say (no target set, or the period is over).
function progress({ target, realisasi, from, to, today }) {
  if (target == null) return { target: null, realisasi, sisa: null, persen: null, perMinggu: null, tercapai: false };
  const sisa = Math.max(0, target - realisasi);
  const persen = target > 0 ? Math.max(0, Math.floor(realisasi / target * 100)) : 100;
  const start = today > from ? today : from;
  const daysLeft = daysFrom(start, to) + 1;
  const perMinggu = daysLeft <= 0 ? null : sisa / Math.max(1, daysLeft / 7);
  return { target, realisasi, sisa, persen, perMinggu, tercapai: realisasi >= target };
}

// "1,5 M", "850 juta", "Rp1.500.000.000". A bare small number ("30") could be
// juta or miliar, so it is not guessed at: null.
function parseRupiah(value) {
  const text = String(value == null ? "" : value).toLowerCase().replace(/\s+/g, " ");
  const unit = text.match(/(^|[^\d.,-])(\d+(?:[.,]\d+)?) ?(miliar|milyar|milliar|m|juta|jt)(?![a-z])/);
  if (unit) {
    const n = Number(unit[2].replace(",", "."));
    return Math.round(n * (unit[3][0] === "m" ? 1e9 : 1e6));
  }
  const plain = text.match(/(^|[^\d.,-])(\d{1,3}(?:[.,]\d{3}){2,}|\d{7,15})(?![\d.,]*\d)/);
  return plain ? Number(plain[2].replace(/[.,]/g, "")) : null;
}

module.exports = { COUNTS, splitWhole, moveNilai, spreadCount, derive, progress, parseRupiah };
