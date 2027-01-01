"use strict";

function normalizePhone_(value) {
  let s = String(value || "").trim();
  if (!s) return "";
  s = s.replace(/[^\d+]/g, "");
  if (s.startsWith("+62")) s = "0" + s.substring(3);
  if (s.startsWith("62")) s = "0" + s.substring(2);
  return s;
}

function titleCase_(str) {
  str = String(str || "").trim();
  if (!str) return "";
  return str.replace(/\b\w/g, (c) => c.toUpperCase());
}

function getFirstMatch_(text, regex) {
  const m = String(text || "").match(regex);
  if (!m) return "";
  return String(m[1] !== undefined ? m[1] : m[0]).trim();
}

// A dot followed by groups of exactly three digits separates thousands, as
// usual in Indonesian ("1.500" = 1500, "1.500,5" = 1500.5). Otherwise a dot
// or comma is the decimal point ("1.5", "1,5", "12.50").
const THOUSANDS_NUMBER_RE_ = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/;

function parseAreaNumber_(raw) {
  const s = String(raw || "");
  const normalized = THOUSANDS_NUMBER_RE_.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(",", ".");
  return parseFloat(normalized) || 0;
}

// Area in m². A value in hectares ("11 HA", "1,5 hektar") is converted:
// 1 ha = 10.000 m².
function parseKnownArea_(text, label, allowApproximate) {
  const re = new RegExp(
    label + "\\s*[:]?\\s*((?:±|\\+/-|kurang\\s+lebih)\\s*)?"
      + "(\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?(?!\\d)(?!\\.\\d)|\\d+(?:[.,]\\d+)?)"
      + "(\\s*(?:ha|hektar|hektare)\\b)?",
    "i"
  );
  const match = String(text || "").match(re);
  if (!match || (match[1] && !allowApproximate)) return 0;
  const value = parseAreaNumber_(match[2]);
  return match[3] ? Math.round(value * 10000) : value;
}

function parseRoomCountText_(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const plus = s.match(/(\d+)\s*\+\s*(\d+)/);
  if (plus) {
    const a = parseInt(plus[1], 10);
    const b = parseInt(plus[2], 10);
    if (isNaN(a) || isNaN(b) || a > 20 || b > 20) return "";
    return a + "+" + b;
  }
  const m = s.match(/\d+/);
  if (!m) return "";
  const n = parseInt(m[0], 10);
  if (isNaN(n) || n > 20) return "";
  return String(n);
}

function bersihkanHargaProperti(teksHarga) {
  if (!teksHarga) return 0;
  let str = String(teksHarga).toLowerCase().trim();
  str = str.replace(/(?:\/\s*m\s*[2²]\b|\/\s*meter\b|per\s*meter\b|\bper\s*m\s*[2²]\b).*$/i, "").trim();

  const matchHarga = str.match(/\d+(?:[.,]\d+)?\s*(?:miliar|milyar|m(?!\s*[2²])|jutaan|juta|jt|ribu|rb)/i);
  if (matchHarga) str = matchHarga[0];

  str = str.replace(/rp/gi, "");
  str = str.replace(/\s+/g, "");

  let pengali = 1;
  if (/miliar|milyar/i.test(str)) pengali = 1000000000;
  else if (/juta|jt/i.test(str)) pengali = 1000000;
  else if (/ribu|rb/i.test(str)) pengali = 1000;
  else if (/\d+(?:[.,]\d+)?m\b(?!\s*[2²])/i.test(str)) pengali = 1000000000;

  str = str.replace(/[^\d.,]/g, "");
  str = str.replace(/,/g, ".");

  const dotCount = (str.match(/\./g) || []).length;
  if (dotCount > 1) {
    str = str.replace(/\./g, "");
  } else if (dotCount === 1) {
    const belakang = str.split(".")[1] || "";
    if (belakang.length === 3 && pengali === 1) str = str.replace(/\./g, "");
  }

  const num = parseFloat(str) || 0;
  return Math.round(num * pengali);
}

// A "Harga" section sometimes lists more than one price option (e.g. a
// yearly vs. monthly rent split across bullet points, or the actual number
// sitting on the line *after* a "DIBAWAH NJOP"-style annotation instead of
// on the "Harga" line itself). Scanning the whole block for every
// price-looking token — instead of only the first regex match on the
// "Harga" line — catches both cases. This has to be a single token scan
// rather than splitting the block into pieces first: Indonesian decimals
// use a comma ("1,5 M"), so splitting on commas to separate multiple price
// options would also break apart a single decimal price.
function periodAfterPrice_(text) {
  const match = String(text || "").split(/\r?\n/)[0].match(
    /^\s*(?:\/\s*|per\s*)(?:(\d+(?:[.,]\d+)?)\s*)?(tahun|thn|years?|bulan|bln|months?)\b/i
  );
  if (!match) return { period: "", periodLength: 1 };
  const unit = match[2].toLowerCase();
  return {
    period: /^(?:tahun|thn|years?)$/.test(unit) ? "year" : "month",
    periodLength: Number(String(match[1] || "1").replace(",", ".")) || 1
  };
}

function collectBarePriceCandidates_(line) {
  const out = [];
  const amountRe = /(?:^|[^\w])((?:\d{1,3}(?:[.,]\d{3}){2,})|\d{8,})(?!\s*(?:miliar|milyar|juta|jt|ribu|rb|m)\b)/gi;
  line = String(line || "");
  for (const match of line.matchAll(amountRe)) {
    const before = line.slice(0, match.index + match[0].length - match[1].length);
    if (/\b(?:rp|idr)\.?\s*$/i.test(before)) continue;
    const value = bersihkanHargaProperti(match[1]);
    if (value > 0) out.push({ value, isPerM2: false, ...periodAfterPrice_(line.slice(match.index + match[0].length)) });
  }
  return out;
}

function collectHargaCandidates_(block) {
  if (!block) return [];
  const tokenRe = /(\d+(?:[.,]\d+)?)\s*(miliar|milyar|jutaan|juta|jt|ribu|rb|m(?!\s*[2²]))\b(\s*\/\s*m\s*[2²]|\s*\/\s*meter\b|\s*per\s*meter\b|\s*per\s*m\s*[2²]\b)?/gi;
  const out = [];
  for (const m of block.matchAll(tokenRe)) {
    if (m[2].toLowerCase() === "m" && !m[3]) {
      const lineStart = block.lastIndexOf("\n", m.index - 1) + 1;
      const clauseBefore = block.slice(lineStart, m.index).toLowerCase().split(/[;,]/).pop();
      const measurementAt = Math.max(
        clauseBefore.lastIndexOf("luas"), clauseBefore.lastIndexOf("dimensi"),
        clauseBefore.lastIndexOf("ukuran"), clauseBefore.lastIndexOf("panjang"),
        clauseBefore.lastIndexOf("lebar"), clauseBefore.lastIndexOf("tinggi")
      );
      const priceAt = Math.max(clauseBefore.lastIndexOf("harga"), clauseBefore.lastIndexOf("rp"));
      if (measurementAt > priceAt) continue;
    }
    const value = bersihkanHargaProperti(m[0]);
    if (value > 0) out.push({
      value,
      isPerM2: !!m[3],
      ...periodAfterPrice_(block.slice(m.index + m[0].length))
    });
  }

  // Also accept explicit Rupiah written without a unit, e.g. "Rp
  // 1.750.000.000". Only scan tokens carrying the Rp marker so dimensions,
  // years, room counts, and location distances cannot become prices.
  const rupiahRe = /\b(?:rp|idr)\.?\s*(\d[\d.,]*\d|\d)(?!\s*(?:miliar|milyar|juta|jt|ribu|rb|m)\b)/gi;
  for (const m of block.matchAll(rupiahRe)) {
    const value = bersihkanHargaProperti(m[0]);
    if (value > 0) out.push({
      value,
      isPerM2: false,
      ...periodAfterPrice_(block.slice(m.index + m[0].length))
    });
  }
  return out;
}

function findHargaHeadings_(text) {
  text = String(text || "");
  const out = [];
  const headingRe = /\b(?:harga|hrg|price|rent(?:al)?\s+price)\b\.?/gi;
  for (const match of text.matchAll(headingRe)) {
    const lineStart = text.lastIndexOf("\n", match.index - 1) + 1;
    const lineEnd = text.indexOf("\n", match.index);
    const currentLine = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    const fromHeading = currentLine.slice(match.index - lineStart);
    const candidatesOnLine = collectHargaCandidates_(fromHeading);
    const barePricesOnLine = collectBarePriceCandidates_(fromHeading);
    const headingOnlyLine = !currentLine.slice(0, match.index - lineStart).trim()
      && /^(?:harga(?:\s+(?:tanah|sewa|mulai(?:\s+dari)?))?|hrg\.?(?:\s+sewa)?|price|rent(?:al)?\s+price)\s*[:\-]?\s*$/i.test(currentLine.trim());
    let hasPrice = candidatesOnLine.length > 0 || barePricesOnLine.length > 0;
    let barePricesAfterHeading = barePricesOnLine;
    if (!hasPrice && headingOnlyLine && lineEnd >= 0) {
      const nextLine = text.slice(lineEnd + 1).split(/\r?\n/).find((line) => line.trim()) || "";
      barePricesAfterHeading = collectBarePriceCandidates_(nextLine);
      hasPrice = collectHargaCandidates_(nextLine).length > 0 || barePricesAfterHeading.length > 0;
    }
    // Phrases such as "Dijual Rumah Harga Tanah" are descriptive prose, not
    // price headings. Require a clear price token on the same line, or on the
    // next non-empty line after a standalone Harga heading.
    if (!hasPrice) continue;

    const context = text.slice(match.index, match.index + 40);
    // A room/monthly price is supporting information, not the property's
    // sale price when a later standalone "Harga ..." is present.
    const isSecondary = /^harga\s+per\s+(?:kamar|unit|bulan|tahun)\b/i.test(context);
    out.push({ index: match.index, isSecondary, barePrices: barePricesAfterHeading });
  }
  return out;
}

function findReducedHargaCandidate_(text) {
  const reductionRe = /\b(?:turun(?:\s+harga)?|harga\s+turun)\s+(?:menjadi|jadi|ke)\b/gi;
  const matches = Array.from(String(text || "").matchAll(reductionRe));
  for (let i = matches.length - 1; i >= 0; i--) {
    const after = String(text || "").slice(matches[i].index + matches[i][0].length);
    const lines = after.split(/\r?\n/);
    const sameLine = collectHargaCandidates_(lines[0] || "");
    if (sameLine.length) return sameLine[0];

    const nextLine = lines.slice(1).find((line) => line.trim()) || "";
    if (/^\s*(?:rp\s*)?\d/i.test(nextLine)) {
      const nextLineCandidates = collectHargaCandidates_(nextLine);
      if (nextLineCandidates.length) return nextLineCandidates[0];
    }
  }
  return null;
}

// Marks where the contact footer starts, so the Harga block being read (or
// rewritten) stops there instead of running into it. Canonically "Hubungi :"
// (canonicalAgentFooter_), but older/hand-written narratives sometimes use
// "Hub <Name>" instead — matching only "hubungi" caused a real production
// bug where replaceHargaBlock_ swallowed a whole listing's contact info and
// hashtags because it never found a boundary and fell through to "end of text".
const FOOTER_LINE_RE_ = /^\s*hub(?:ungi)?\b/im;

// Lines that are listing specs, never part of a Harga block.
const SPEC_LINE_RE_ = /^\s*(?:luas|lt\b|lb\b|kamar|kt\b|km\b|listrik|air\b|sumber\s+air|sertifikat|shm\b|hgb\b|hadap|furnished|semi\s+furnished|unfurnished|garasi|carport|full\s+bangunan|lebar|jumlah\s+lantai)/i;

function extractHarga_(text, luasTanah, luasBangunan) {
  text = String(text || "");
  luasTanah = Number(luasTanah) || 0;
  luasBangunan = Number(luasBangunan) || 0;

  let candidates = [];

  const reducedCandidate = findReducedHargaCandidate_(text);
  if (reducedCandidate) candidates = [reducedCandidate];

  if (!candidates.length) {
    const hargaHeadings = findHargaHeadings_(text);
    // Prefer the last standalone Harga label. This handles compact, manually
    // pasted narratives such as "Harga per kamar 1jt/bulan Harga 1,75M".
    const preferredHeading = hargaHeadings.filter((heading) => !heading.isSecondary).pop();
    const hargaHeading = preferredHeading || hargaHeadings[0];
    if (hargaHeading) {
      const afterHeading = text.slice(hargaHeading.index);
      const footerMatch = afterHeading.match(FOOTER_LINE_RE_);
      const block = (footerMatch ? afterHeading.slice(0, footerMatch.index) : afterHeading)
        .split("\n").slice(0, 8).join("\n");
      candidates = collectHargaCandidates_(block);
      (hargaHeading.barePrices || []).forEach((candidate) => candidates.push(candidate));
    }
  }

  if (!candidates.length) {
    const sewaMatch = text.match(
      /^disewakan\s+.*?(\d+(?:[.,]\d+)?\s*(?:m|miliar|milyar|jt|juta|rb|ribu).*)$/im
    );
    if (sewaMatch) candidates = collectHargaCandidates_(sewaMatch[1]);
  }

  if (!candidates.length) {
    // Without an explicit Harga heading, only trust the opening line. A
    // whole-document scan can promote dimensions in the specs to prices.
    const openingLine = text.split(/\r?\n/)[0] || "";
    candidates = collectHargaCandidates_(openingLine);
  }

  // If annual and monthly rental options are listed together, use the annual
  // option. When only multi-year totals are present, normalize them to a
  // one-year rate before comparing the options.
  const annualCandidates = candidates.filter((candidate) => candidate.period === "year");
  if (annualCandidates.length) {
    const directAnnual = annualCandidates.filter((candidate) => candidate.periodLength <= 1);
    candidates = directAnnual.length
      ? directAnnual
      : annualCandidates.map((candidate) => ({
        ...candidate,
        value: Math.round(candidate.value / candidate.periodLength),
        periodLength: 1
      }));
  }

  // Multiple options → take the priciest. A per-m2 candidate is normalized
  // to a total first (luas tanah, or luas bangunan when a property has no
  // land area of its own, e.g. a unit/kost) so it's compared like-for-like
  // against a flat total price, and so min/max filters see the real total.
  let harga = 0;
  let hargaPerM2 = 0;
  candidates.forEach((cand) => {
    let total = cand.value;
    if (cand.isPerM2) {
      const luas = luasTanah > 0 ? luasTanah : luasBangunan;
      total = luas > 0 ? Math.round(cand.value * luas) : 0;
    }
    if (total > harga) {
      harga = total;
      hargaPerM2 = cand.isPerM2 ? cand.value : 0;
    }
  });

  return { harga, hargaPerM2 };
}

// ---- Revision-request narrative rewriting --------------------------------
// Counterparts to extractHarga_'s block-boundary detection, but for WRITING
// a new value back into an existing narrative instead of reading one out.
// Used when a Revision Request is applied: the "Data Properti" sheet cell
// and this narrative text are updated together so a later re-import can't
// silently revert the sheet back to a stale value parsed from a stale file.

function insertBeforeHubungiOrEnd_(text, newLine) {
  text = String(text || "");
  const footerMatch = text.match(FOOTER_LINE_RE_);
  if (footerMatch) {
    return (text.slice(0, footerMatch.index) + newLine + "\n\n" + text.slice(footerMatch.index))
      .replace(/\n{3,}/g, "\n\n");
  }
  return (text.replace(/\n*$/, "") + "\n\n" + newLine + "\n");
}

function replaceHargaBlock_(text, newHargaLineText) {
  text = String(text || "");
  const newLine = "Harga " + String(newHargaLineText || "").trim();
  const hargaHeading = text.match(/^harga\b.*$/im);
  if (!hargaHeading) return insertBeforeHubungiOrEnd_(text, newLine);

  const startIdx = hargaHeading.index;
  const afterHeading = text.slice(startIdx);
  const footerMatch = afterHeading.match(FOOTER_LINE_RE_);
  // If no footer marker is found at all (an unanticipated contact-line
  // convention), cap how much gets deleted instead of falling through to
  // "rest of the file" — same 8-line cap extractHarga_ already uses to
  // bound a Harga block, so a completely unmatched footer style can only
  // ever eat a few blank/price lines, never the contact info and hashtags.
  let blockEndIdx = startIdx + afterHeading.length;
  if (footerMatch) {
    blockEndIdx = startIdx + footerMatch.index;
  } else {
    const lines = afterHeading.split("\n").slice(0, 8);
    blockEndIdx = startIdx + lines.join("\n").length;
  }
  // An agent's own narrative may put Harga above the specs ("Harga 1M" then
  // "Luas Tanah ..."). The block stops at the first spec line so those
  // lines are kept.
  const blockLines = text.slice(startIdx, blockEndIdx).split("\n");
  const specAt = blockLines.findIndex((line, i) => i > 0 && SPEC_LINE_RE_.test(line));
  if (specAt > 0) blockEndIdx = startIdx + blockLines.slice(0, specAt).join("\n").length + 1;

  const before = text.slice(0, startIdx);
  const after = text.slice(blockEndIdx);
  return (before + newLine + (specAt > 0 ? "\n" : "\n\n") + after).replace(/\n{3,}/g, "\n\n");
}

// Mechanical only: find a line starting with `label` and replace the whole
// line with `newFullLine`; insert it (before the "Hubungi" footer, or at
// the end) if no such line exists yet. Composing the *correct* text for
// newFullLine (label + value + any suffix, per field-specific convention)
// is buildRevisionLine_'s job below — this function doesn't know about
// individual fields.
function replaceLabeledLine_(text, label, newFullLine) {
  text = String(text || "");
  const re = new RegExp("^" + label + "\\b.*$", "im");
  const match = text.match(re);
  if (!match) return insertBeforeHubungiOrEnd_(text, newFullLine);
  return text.slice(0, match.index) + newFullLine + text.slice(match.index + match[0].length);
}

// Furnished wording seen in narratives: "Furnished", "Full Furnish",
// "Fully furnished", "Semi-Furnished", "Non Furnished", "Unfurnished",
// "Tidak furnished", "Furnished: Tidak". A negative must win over the bare
// word "furnished" it also contains.
const FURNISH_WORD_ = "furni(?:sh|s)(?:ed)?";
const FURNISH_NEG_ = "(?:non|un|tidak|tdk|tanpa|belum|blm|bukan|no|not)";
const FURNISH_NEG_RE_ = new RegExp("\\b" + FURNISH_NEG_ + "[\\s\\-_]*" + FURNISH_WORD_ + "\\b", "i");
const FURNISH_SEMI_RE_ = new RegExp("\\bsemi[\\s\\-_]*" + FURNISH_WORD_ + "\\b", "i");
const FURNISH_FULL_RE_ = new RegExp("\\b(?:fully?[\\s\\-_]*)?" + FURNISH_WORD_ + "\\b", "i");
// "Furnished: Tidak" at the start of a line (not "Semi furnished: ...").
const FURNISH_LABEL_RE_ = new RegExp("^[ \\t\\-•*]*" + FURNISH_WORD_ + "[ \\t]*[:=][ \\t]*([a-z]+)", "im");
const FURNISH_NO_VALUES_ = new Set(["tidak", "tdk", "no", "non", "none", "kosong", "kosongan", "belum", "blm",
  "tanpa", "bukan", "not", "unfurnished", "unfurnish"]);
const FURNISH_YES_VALUES_ = new Set(["ya", "yes", "y", "full", "fully", "lengkap", "ada", "furnished", "furnish"]);
// A whole line that only states furnished-ness, so a revision can replace it.
const FURNISH_LINE_RE_ = new RegExp("^[ \\t]*(?:(?:" + FURNISH_NEG_ + "|semi|fully?)[ \\t\\-_]*)?" + FURNISH_WORD_
  + "(?:[ \\t]*[:=][ \\t]*[a-z]+(?:[ \\t]+[a-z]+)?)?[ \\t]*$", "im");

// "Ya", "Semi", "Tidak", or "" when the text does not mention it.
function detectFurnished_(text) {
  text = String(text || "");
  const label = text.match(FURNISH_LABEL_RE_);
  if (label) {
    const value = label[1].toLowerCase();
    if (FURNISH_NO_VALUES_.has(value)) return "Tidak";
    if (value === "semi") return "Semi";
    if (FURNISH_YES_VALUES_.has(value)) return "Ya";
  }
  if (FURNISH_NEG_RE_.test(text)) return "Tidak";
  if (FURNISH_SEMI_RE_.test(text)) return "Semi";
  if (FURNISH_FULL_RE_.test(text)) return "Ya";
  return "";
}

// Furnished has no separate value line — it's rendered as the bare word
// "Furnished" / "Semi Furnished", or no line at all for "Tidak" (see
// extractData's furnished detection and buildListingNarrative_ above).
function replaceFurnishedLine_(text, newValue) {
  text = String(text || "");
  const match = text.match(FURNISH_LINE_RE_);
  const value = String(newValue || "").trim();
  const newLine = value === "Ya" ? "Furnished" : value === "Semi" ? "Semi Furnished" : "";

  if (!match) return newLine ? insertBeforeHubungiOrEnd_(text, newLine) : text;
  if (!newLine) {
    return (text.slice(0, match.index) + text.slice(match.index + match[0].length))
      .replace(/\n{3,}/g, "\n\n");
  }
  return text.slice(0, match.index) + newLine + text.slice(match.index + match[0].length);
}

// Area lives inline in the opening sentence ("Dijual Rumah di BSD"), not as
// its own "Label value" line — mirrors the same pattern extractData uses to
// read it (getFirstMatch_ with /(?:Dijual|Disewakan|Disewa).*?\s+di\s+.../i),
// but only replaces the "di <area>" tail so the verb/tipe prefix is untouched.
function replaceAreaLine_(text, newArea) {
  text = String(text || "");
  const re = /^((?:Dijual|Disewakan|Disewa)\b.*?\s+di\s+).+$/im;
  const match = text.match(re);
  if (!match) return text;
  const newLine = match[1] + String(newArea || "").trim();
  return text.slice(0, match.index) + newLine + text.slice(match.index + match[0].length);
}

// Composes the full narrative line for a "labeled"/"garasi" field's new
// value, mirroring buildListingNarrative_'s exact per-field conventions
// (some fields skip re-prefixing the label if the value already has it).
function buildRevisionLine_(fieldMeta, newValue) {
  const label = fieldMeta.label;
  const value = String(newValue || "").trim();
  if (fieldMeta.kind === "garasi") return parkLine_(label, value);
  if (fieldMeta.sheetCol === "listrik") {
    return /watt/i.test(value) ? "Listrik " + value : "Listrik " + value + " Watt";
  }
  if (fieldMeta.sheetCol === "sumber_air" || fieldMeta.sheetCol === "sertifikat") {
    return new RegExp("^" + label + "\\b", "i").test(value) ? value : label + " " + value;
  }
  return label + " " + value + (fieldMeta.suffix || "");
}

// Abbreviated specs: "LT 120 LB 90 KT 3 KM 2", "3KT 2KM", "LT/LB 120/90".
// Each abbreviation takes the number next to it. When a number sits on both
// sides ("... 90 KT 3 KM ..."), the line's own order decides: a line that
// starts with an abbreviation puts the number after it, one that starts with
// a number puts it before. Areas under 10 m² are ignored ("Lt 2" is usually
// lantai 2), as are room counts over 20 ("5 km dari tol" can still read as
// 5 kamar mandi, as before).
const SPEC_ABBR_NUMBER_ = "\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?(?![\\d.])|\\d+(?:[.,]\\d+)?(?:[ \\t]*\\+[ \\t]*\\d+)?";
function readSpecAbbreviations_(text) {
  const out = {};
  const keep = (abbr, raw, hectares) => {
    if (out[abbr] !== undefined) return;
    if (abbr === "LT" || abbr === "LB") {
      const value = parseAreaNumber_(raw);
      const area = hectares ? Math.round(value * 10000) : value;
      if (area >= 10) out[abbr] = area;
    } else {
      const rooms = parseRoomCountText_(raw);
      if (rooms) out[abbr] = rooms;
    }
  };
  String(text || "").split(/\r?\n/).forEach((rawLine) => {
    // Units go first, so the "2" of "m2" is not read as a number.
    const line = rawLine.replace(/(?<![A-Za-z])(?:m2|m²|meter(?:\s*persegi)?|m)(?![A-Za-z0-9])/gi, " ");
    const pair = line.match(new RegExp("(?<![A-Za-z])(LT|KT)\\s*\\/\\s*(LB|KM)(?![A-Za-z])[\\s:=.]*(" + SPEC_ABBR_NUMBER_ + ")\\s*(?:m2|m²|m)?\\s*\\/\\s*(" + SPEC_ABBR_NUMBER_ + ")", "i"));
    if (pair) {
      keep(pair[1].toUpperCase(), pair[3]);
      keep(pair[2].toUpperCase(), pair[4]);
    }
    const tokens = [];
    const re = new RegExp("(?<![0-9.,])(" + SPEC_ABBR_NUMBER_ + ")([ \\t]*(?:ha|hektar|hektare)\\b)?|(?<![A-Za-z])(LT|LB|KT|KM)(?![A-Za-z])", "gi");
    for (const m of line.matchAll(re)) {
      tokens.push(m[3] ? { abbr: m[3].toUpperCase() } : { num: m[1], hectares: !!m[2] });
    }
    if (!tokens.length) return;
    const numberFirst = tokens[0].num !== undefined;
    tokens.forEach((t, i) => {
      if (!t.abbr) return;
      const before = tokens[i - 1] && tokens[i - 1].num !== undefined ? tokens[i - 1] : null;
      const after = tokens[i + 1] && tokens[i + 1].num !== undefined ? tokens[i + 1] : null;
      const pick = before && after ? (numberFirst ? before : after) : (before || after);
      if (pick) keep(t.abbr, pick.num, pick.hectares);
    });
  });
  return out;
}

function extractData(text, fileName, bulanTahun, agentDatabase) {
  text = String(text || "");
  fileName = String(fileName || "");
  bulanTahun = String(bulanTahun || "");
  const upperFileName = fileName.toUpperCase();
  const code = upperFileName.substring(0, 2);

  const kategori =
    code[0] === "J" ? "Jual" :
    code[0] === "S" ? "Sewa" :
    "Unknown";

  const tipeMap = {
    T: "Tanah", R: "Rumah", U: "Ruko", K: "Kost",
    N: "Kantor", P: "Pabrik", A: "Apartemen", G: "Gudang", S: "Ruang Usaha"
  };

  let tipe =
    (code === "JR" && /kost/i.test(fileName))
      ? "Kost"
      : (tipeMap[code[1]] || "Unknown");

  let area = getFirstMatch_(text, /(?:Dijual|Disewakan|Disewa).*?\s+di\s+([^\n]+)/i);
  if (!area) area = fileName.replace(/\.txt$/i, "").trim();

  const abbr = readSpecAbbreviations_(text);
  let luasTanah = parseKnownArea_(text, "Luas Tanah") || abbr.LT || 0;
  let luasBangunan = parseKnownArea_(text, "Luas Bangunan") || abbr.LB || 0;
  const luasUnit = parseKnownArea_(text, "Luas Unit");
  if (!luasBangunan && luasUnit) luasBangunan = luasUnit;
  const isTanahListing = tipe === "Tanah" || /^.*\btanah\b/i.test(text.split(/\r?\n/)[0] || "");
  if (!luasTanah && isTanahListing) {
    luasTanah = parseKnownArea_(text, "Luas(?!\\s*(?:Tanah|Bangunan|Unit))");
    if (!luasTanah) {
      const ukuran = text.match(/\b(?:ukuran|dimensi)(?:\s+tanah)?\s*[:\-]?\s*(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)/i);
      if (ukuran) {
        const panjang = Number(String(ukuran[1]).replace(",", ".")) || 0;
        const lebar = Number(String(ukuran[2]).replace(",", ".")) || 0;
        luasTanah = panjang * lebar;
      }
    }
  }
  if (/full bangunan/i.test(text) && luasTanah) luasBangunan = luasTanah;

  // Approximate areas remain excluded from the stored area fields, but can
  // still be used to estimate a total when the listed price is per m².
  const luasTanahForHarga = luasTanah || parseKnownArea_(text, "Luas Tanah", true);
  const luasBangunanForHarga = luasBangunan || luasUnit
    || parseKnownArea_(text, "Luas Bangunan", true)
    || parseKnownArea_(text, "Luas Unit", true)
    || (/full bangunan/i.test(text) ? luasTanahForHarga : 0);
  const hargaResult = extractHarga_(text, luasTanahForHarga, luasBangunanForHarga);
  const harga = hargaResult.harga;
  const hargaPerM2 = hargaResult.hargaPerM2;

  let kamarTidur = parseRoomCountText_(getFirstMatch_(text, /Kamar Tidur\s*[:\-]?\s*([^\n]+)/i));
  let kamarMandi = parseRoomCountText_(getFirstMatch_(text, /Kamar Mandi\s*[:\-]?\s*([^\n]+)/i));

  if (!kamarTidur) kamarTidur = abbr.KT || "";
  if (!kamarMandi) kamarMandi = abbr.KM || "";
  if (isNaN(parseInt(kamarTidur, 10)) || parseInt(kamarTidur, 10) > 20) kamarTidur = "";
  if (isNaN(parseInt(kamarMandi, 10)) || parseInt(kamarMandi, 10) > 20) kamarMandi = "";

  const listrik = getFirstMatch_(text, /Listrik\s*[:]?\s*(\d+)/i);

  let sumberAir = "";
  if (/PDAM/i.test(text)) sumberAir = "PDAM";
  if (/Artetis|Artesis|Sumur Bor/i.test(text)) {
    sumberAir = sumberAir ? sumberAir + " + Sumur Bor" : "Sumur Bor";
  }
  if (/Sumur/i.test(text) && !sumberAir) sumberAir = "Sumur";

  const furnished = detectFurnished_(text) || "Tidak";

  let hadap = "";
  const hadapMatch = text.match(
    /hadap\s*[:\-]?\s*(utara|selatan|timur|barat|timur laut|barat laut|barat daya|tenggara)/i
  );
  if (hadapMatch) hadap = titleCase_(hadapMatch[1]);

  let garasiRaw = getFirstMatch_(text, /Garasi\s*[:\-]?\s*([^\n]+)/i);
  let garasi = parseRoomCountText_(garasiRaw);
  if (garasi) garasi = garasi + " mobil";

  const sertifikat = getFirstMatch_(text, /Sertifikat\s*[:]?\s*([^\n]+)/i);

  let agen = "";
  let kontak = "";
  const agentMatch = upperFileName.match(/\b(HP[A-Z0-9]{3,})\b/);
  if (agentMatch) {
    const codeAgent = agentMatch[1].trim();
    const agent = agentDatabase[codeAgent];
    if (agent) {
      agen = agent.nama || codeAgent;
      kontak = agent.hp || "";
    } else {
      agen = codeAgent;
      kontak = "";
    }
  }

  return {
    kategori,
    tipe,
    area,
    harga,
    hargaPerM2,
    luasTanah,
    luasBangunan,
    kamarTidur,
    kamarMandi,
    listrik,
    sumberAir,
    furnished,
    fullBangunan: /full bangunan/i.test(text) ? "Ya" : "Tidak",
    hadap,
    garasi,
    sertifikat,
    kontak,
    agen,
    bulanTahun,
    sold: ""
  };
}

function sanitizeDriveName_(name) {
  return String(name || "")
    .replace(/[\/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .substring(0, 180);
}

function hargaForTitle_(harga) {
  let s = String(harga || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  s = s.replace(/^rp\.?\s*/i, "");
  s = s.replace(
    /(\d+(?:[.,]\d+)?)\s*(?:juta|jt)\b(?:\s*(?:\/|\bper\b)?\s*(?:tahun|thn|th|year))?/gi,
    "$1JT"
  );
  s = s.replace(/(\d+(?:[.,]\d+)?)\s*(?:miliar|milyar)\b/gi, "$1M");
  s = s.replace(/\s*(?:\/|\bper\b)\s*(?:tahun|thn|th|year)\b/gi, "");
  s = s.replace(/\b(?:tahun|thn)\b/gi, "");
  s = s.replace(/\s*(?:\/|\bper\b)?\s*(?:bulan|bln|month)\b/gi, "BLN");
  s = s.replace(/\s+(JT|M|BLN)\b/gi, "$1");
  s = s.replace(/\b(JT|M)BLN\b/gi, "$1BLN");
  return s.replace(/\s+/g, " ").trim();
}

function stripDataUrl_(value) {
  return String(value || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
}

function normalizeImageExt_(ext, mime) {
  const e = String(ext || "").toLowerCase().replace(/^\./, "").trim();
  if (["png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "avif", "bmp", "tif", "tiff"].includes(e)) {
    return e === "jpeg" ? "jpg" : e;
  }
  const m = String(mime || "").toLowerCase();
  if (m.indexOf("png") >= 0) return "png";
  if (m.indexOf("webp") >= 0) return "webp";
  if (m.indexOf("gif") >= 0) return "gif";
  if (m.indexOf("heic") >= 0) return "heic";
  if (m.indexOf("heif") >= 0) return "heif";
  if (m.indexOf("avif") >= 0) return "avif";
  if (m.indexOf("bmp") >= 0) return "bmp";
  if (m.indexOf("tif") >= 0) return "tiff";
  return "jpg";
}

function parkLine_(label, value) {
  const v = String(value || "").trim();
  if (!v) return "";
  if (new RegExp("^" + label + "\\b", "i").test(v)) return v;
  if (/mobil/i.test(v)) return label + " " + v;
  return label + " " + v + " mobil";
}

function formatPhoneDisplay_(hp) {
  const d = String(hp || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.length < 8) return d;
  return d.replace(/(\d{4})(\d{4})(\d+)/, "$1-$2-$3");
}

function listingHashtags_(agent) {
  return "#HepiProperty #HepiPropertySemarang #JualanPropertyItuAsyik #SingPentingHepi #" + String(agent && agent.kode || "").toUpperCase();
}

function canonicalAgentFooter_(agent) {
  agent = agent || {};
  const lines = [];
  lines.push("Hubungi : ");
  lines.push(agent.nama || agent.kode || "");
  const hp = formatPhoneDisplay_(agent.hp);
  if (hp) lines.push(hp);
  lines.push("");
  lines.push(listingHashtags_(agent));
  return lines.join("\n");
}

function buildListingNarrative_(fields, agent) {
  fields = fields || {};
  agent = agent || {};
  const verb = fields.kategori === "Sewa" ? "Disewakan" : "Dijual";
  const lines = [];
  lines.push(verb + " " + fields.tipe + " di " + fields.daerah);
  lines.push("");
  if (fields.luasTanah) lines.push("Luas Tanah " + fields.luasTanah + " m²");
  if (fields.luasBangunan) lines.push("Luas Bangunan " + fields.luasBangunan + " m²");
  if (fields.kamarTidur) lines.push("Kamar Tidur " + fields.kamarTidur);
  if (fields.kamarMandi) lines.push("Kamar Mandi " + fields.kamarMandi);
  if (fields.listrik) {
    lines.push(/watt/i.test(fields.listrik) ? "Listrik " + fields.listrik : "Listrik " + fields.listrik + " Watt");
  }
  if (fields.air) {
    lines.push(/^air\b/i.test(fields.air) ? fields.air : "Air " + fields.air);
  }
  if (fields.sertifikat) {
    lines.push(/^sertifikat\b/i.test(fields.sertifikat) ? fields.sertifikat : "Sertifikat " + fields.sertifikat);
  }
  if (fields.hadap) lines.push("Hadap " + fields.hadap);
  if (fields.furnished === "Ya") lines.push("Furnished");
  else if (fields.furnished === "Semi") lines.push("Semi Furnished");
  const gLine = parkLine_("Garasi", fields.garasi);
  const cLine = parkLine_("Carport", fields.carport);
  if (gLine) lines.push(gLine);
  if (cLine) lines.push(cLine);
  if (fields.fullBangunan) lines.push("Full Bangunan");
  if (fields.narasi) {
    lines.push("");
    lines.push(fields.narasi);
  }
  lines.push("");
  let hargaLine = "Harga " + fields.harga;
  if (fields.nego) hargaLine += " nego";
  lines.push(hargaLine);
  lines.push("");
  lines.push(canonicalAgentFooter_(agent).trim());
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function isImageName_(name) {
  return /\.(png|jpg|jpeg|webp|gif|heic|heif|avif|bmp|tif|tiff)$/i.test(String(name || "").toLowerCase());
}

// ---- Input Listing from a Form Listing ----
//
// Reads an agent's free-text narrative into the fields of an Input Listing
// card. It is only a starting point: the admin checks every field before
// saving, and anything not found is left empty for the admin to fill in.

const LISTING_TIPE_WORDS_ = [
  ["Ruang Usaha", /\bruang\s+usaha\b/i],
  ["Apartemen", /\bapart(?:emen|ment)?\b|\bapt\b/i],
  ["Kost", /\bkos(?:t|an|-kosan)?\b/i],
  ["Gudang", /\bgudang\b/i],
  ["Ruko", /\bruko\b/i],
  ["Tanah", /\btanah\b|\bkavling\b|\bkapling\b/i],
  ["Rumah", /\brumah\b/i]
];

function listingHeadline_(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /\b(?:dijual|disewakan|disewa|for\s+sale|for\s+rent)\b/i.test(l)) || lines[0] || "";
}

function kategoriFromText_(text) {
  const sewa = /\b(?:disewakan|disewa|sewa|for\s+rent)\b/i.test(text);
  const jual = /\b(?:dijual|jual|for\s+sale)\b/i.test(text);
  if (sewa && !jual) return "Sewa";
  if (jual && !sewa) return "Jual";
  return "";
}

function tipeFromHeadline_(headline) {
  let best = null;
  LISTING_TIPE_WORDS_.forEach(([tipe, re]) => {
    const m = headline.match(re);
    if (m && (!best || m.index < best.index)) best = { tipe, index: m.index };
  });
  if (!best) return "";
  // "Rumah Kost" is a kost.
  if (best.tipe === "Rumah" && LISTING_TIPE_WORDS_[2][1].test(headline)) return "Kost";
  return best.tipe;
}

function hargaShortText_(n) {
  if (!(n > 0)) return "";
  if (n >= 1e9) return String(Math.round(n / 1e7) / 100).replace(".", ",") + "M";
  if (n >= 1e6) return String(Math.round(n / 1e4) / 100).replace(".", ",") + " juta";
  return String(n);
}

// The price as the agent wrote it ("1,5M", "70 juta/tahun"), plus "nego".
function hargaTextFromNarrative_(text) {
  const headings = findHargaHeadings_(text);
  const heading = headings.filter((h) => !h.isSecondary).pop() || headings[0];
  if (!heading) return { harga: "", nego: false };
  const lines = text.slice(heading.index).split(/\r?\n/);
  let line = lines[0].replace(/^\s*(?:harga|hrg|price|rent(?:al)?\s+price)\b\.?\s*(?:jual|sewa|mulai(?:\s+dari)?)?\s*[:\-=]?\s*/i, "");
  if (!/\d/.test(line)) line = lines.slice(1).find((l) => l.trim()) || "";
  const nego = /\bnego\b/i.test(line);
  line = line
    .replace(/\(?\s*(?:bisa\s+)?nego(?:tiable|\s+tipis|\s+sampai\s+deal)?\s*\)?/gi, " ")
    .replace(/^\s*rp\.?\s*/i, "")
    .replace(/\s+/g, " ")
    .replace(/[\s,.;:\-]+$/, "")
    .trim();
  return { harga: line.slice(0, 40), nego };
}

function readListingFields_(text) {
  text = String(text || "").replace(/\r\n/g, "\n");
  const headline = listingHeadline_(text);
  const data = extractData(text, "", "", {});
  const hargaText = hargaTextFromNarrative_(text);
  const daerah = getFirstMatch_(headline, /\s+di\s+(.+)$/i)
    .replace(/\s+(?:dijual|disewakan|disewa|jual|sewa|cepat|murah|bu|harga)\b.*$/i, "")
    .replace(/[\s.,;:!\-]+$/, "")
    .slice(0, 60);
  let sertifikat = String(data.sertifikat || "").trim();
  if (!sertifikat) {
    const m = text.match(/\b(SHM|SHGB|HGB|AJB|PPJB|Girik|Petok\s*D|Letter\s*C|Strata\s*Title)\b/i);
    if (m) sertifikat = /^(shm|shgb|hgb|ajb|ppjb)$/i.test(m[1]) ? m[1].toUpperCase() : titleCase_(m[1].toLowerCase());
  }
  const num = (v) => (Number(v) > 0 ? String(v) : "");
  return {
    kategori: kategoriFromText_(headline) || kategoriFromText_(text),
    tipe: tipeFromHeadline_(headline),
    daerah,
    harga: hargaText.harga || hargaShortText_(data.harga),
    nego: hargaText.nego,
    luasTanah: num(data.luasTanah),
    // As written, even with "Full Bangunan" (which copies LT into LB).
    luasBangunan: num(parseKnownArea_(text, "Luas Bangunan") || readSpecAbbreviations_(text).LB || data.luasBangunan),
    kamarTidur: String(data.kamarTidur || ""),
    kamarMandi: String(data.kamarMandi || ""),
    listrik: String(data.listrik || ""),
    air: String(data.sumberAir || ""),
    sertifikat: sertifikat.slice(0, 60),
    hadap: String(data.hadap || ""),
    furnished: detectFurnished_(text),
    garasi: parseRoomCountText_(getFirstMatch_(text, /Garasi\s*[:\-]?\s*([^\n]+)/i)),
    carport: parseRoomCountText_(getFirstMatch_(text, /Carport\s*[:\-]?\s*([^\n]+)/i)),
    fullBangunan: /full\s+bangunan/i.test(text)
  };
}

module.exports = {
  LISTING_TIPE_WORDS_,
  readListingFields_,
  normalizePhone_,
  extractHarga_,
  extractData,
  sanitizeDriveName_,
  hargaForTitle_,
  stripDataUrl_,
  normalizeImageExt_,
  buildListingNarrative_,
  isImageName_,
  replaceHargaBlock_,
  replaceLabeledLine_,
  replaceFurnishedLine_,
  detectFurnished_,
  replaceAreaLine_,
  buildRevisionLine_
};
