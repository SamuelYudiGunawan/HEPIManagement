"use strict";

// What an AI says is only used where the text it was given says so too. These
// compare the two: words, amounts of money and plain numbers.

const coach = require("./coach");

function flat(value) {
  return String(value == null ? "" : value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// "1,5 M" and "1,5M" are the same.
function squash(value) {
  return flat(value).replace(/ /g, "");
}

// Whole words of `text`.
function said(value, text) {
  return !!flat(value) && (" " + flat(text) + " ").indexOf(" " + flat(value) + " ") >= 0;
}

function isThousands(text) {
  return /^\d{1,3}(?:[.,]\d{3})+$/.test(text);
}

function toNumber(found) {
  return Number(isThousands(found) ? found.replace(/[.,]/g, "") : found.replace(",", "."));
}

// "1.500 juta", "1,5 M", "250jt", 250000000. null when it has no unit and is
// too small to be rupiah.
function readMoney(value) {
  const m = String(value == null ? "" : value).toLowerCase().match(/(\d+(?:[.,]\d+)*)\s*(miliar|milyar|m(?![a-z])|juta|jt)?/);
  if (!m) return null;
  const unit = !m[2] ? 1 : m[2][0] === "m" ? 1e9 : 1e6;
  const rupiah = Math.round(toNumber(m[1]) * unit);
  return rupiah >= 100000 && rupiah <= 1e13 ? rupiah : null;
}

// Every number in the text, both as a count and as the amounts it could be:
// in "850-900jt" only the second has its unit written.
function numbersIn(text) {
  const counts = new Set(), amounts = new Set();
  (coach.digits(text).match(/\d+(?:[.,]\d+)*/g) || []).forEach((found) => {
    const n = toNumber(found);
    if (!Number.isFinite(n)) return;
    counts.add(n);
    [1, 1e6, 1e9].forEach((unit) => amounts.add(Math.round(n * unit)));
  });
  return { counts, amounts };
}

// Does `sentence` have a number that is not in the numbers of its source?
// "satu" is mostly no count ("salah satu").
function hasStrangeNumber(sentence, numbers) {
  return Array.from(coach.digits(sentence.replace(/(?<!\p{L})satu(?!\p{L})/giu, "")).matchAll(/(\d+(?:[.,]\d+)*)\s*(miliar|milyar|m(?![a-z\d²])|juta|jt)?/g)).some((m) => {
    if (numbers.counts.has(toNumber(m[1]))) return false;
    const rupiah = m[2] ? readMoney(m[0]) : null;
    return rupiah == null || !numbers.amounts.has(rupiah);
  });
}

// The sentences of `answer` whose numbers are all in `source`, without the
// [klien] and [nomor] that took the place of a name or a number.
function keepKnown(answer, source, max) {
  const numbers = numbersIn(source);
  return String(answer || "").split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim())
    .filter((s) => s && !hasStrangeNumber(s, numbers)).join(" ")
    .replace(/\[klien\]/gi, "klien").replace(/\s*\[(?:nomor|email)\]/gi, "").replace(/^klien/, "Klien").trim().slice(0, max);
}

module.exports = { flat, squash, said, isThousands, readMoney, numbersIn, hasStrangeNumber, keepKnown };
