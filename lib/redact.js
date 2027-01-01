"use strict";

// Takes clients out of a text before it goes to an AI provider: phone numbers,
// email addresses, ID numbers, the names on the agent's own Leads, surveys,
// buyer needs and owners, and any name after Pak, Bu, Mas and so on. A name
// that is none of these can still get through, so the page also asks agents
// not to type names. Amounts, dates and counts must survive: the coach needs
// them.

const HONORIFICS = "pak|bu|ibu|bapak|mas|mbak|mba|kak|koko|koh|cik|cici|om|tante";

// Words that are part of many a lead's name ("Buyer Ruko Banyumanik") or that
// follow "ibu" in an ordinary sentence, and must not be taken for a name.
const COMMON = new Set(("pak bu ibu bapak mas mbak mba kak koko koh cik cici om tante dan atau yang untuk dari dengan tapi tidak nggak gak ga belum sudah udah"
  + " sedang akan mau ingin bisa harus masih lagi juga saja aja ini itu sini situ sana kemarin besok hari minggu bulan tahun tadi nanti sekarang pagi siang sore malam"
  + " ada jadi karena kalau kalo saat waktu biar supaya pada oleh para punya pernah selalu sering jarang banyak sedikit sangat sekali terus lalu mungkin katanya bilang"
  + " tanya minta cari lihat liat beli jual sewa bayar nawar tawar telepon telpon chat balas bales datang pergi setuju deal batal survei survey closing nego listing"
  + " rumah ruko tanah gudang kost kos apartemen kavling villa toko kantor pabrik lantai kamar tidur mandi luas harga juta miliar milyar murah mahal"
  + " buyer seller owner pemilik penyewa pembeli penjual penyewanya pembelinya pemiliknya klien client calon investor user lead leads teman saudara keluarga suami istri anak orang"
  + " semarang banyumanik tembalang ungaran candi candisari gajahmungkur ngaliyan mijen pedurungan tlogosari genuk barat timur utara selatan tengah atas bawah"
  + " jalan perum perumahan komplek cluster blok dekat area lokasi kota baru lama hot fix prospek olx rumah123 facebook instagram referensi"
  + " hidup adalah seorang satu dua tiga empat lima sama semua setiap tiap siapa apa kapan kenapa gimana bagaimana berapa dimana saya aku kamu kami kita dia mereka nya").split(" "));

// In COMMON, but also given names: "Hari minta diskon". Taken out when it is
// written with a capital and the next word does not make it a day or a month.
const ALSO_NAMES = ["Hari", "Bulan"];
const TIME_WORDS = "ini|itu|ke|senin|selasa|rabu|kamis|jum'?at|sabtu|minggu|ahad|libur|kerja|raya|esok|depan|lalu|pertama|terakhir|januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember";
// Words before a number that say whose it is not.
const CONTACT = new Set("wa whatsapp hp telp telepon tlp nomor nomer no kontak contact hubungi call phone hepi ktp npwp nik sim kk pbb shm hgb".split(" "));

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isAmount(text) {
  const t = text.trim();
  // 1.500.000.000 (also as a range), or a plain number with zeros at the end.
  return /^\d{1,3}(?:[.,]\d{3})+(?:\s*-\s*\d{1,3}(?:[.,]\d{3})+)?$/.test(t) || (/^[1-9]\d*$/.test(t) && /00000$/.test(t));
}

function takeNumbers(text) {
  return text.replace(/\+?\d[\d\s().-]{6,}\d/g, (found) => {
    if (isAmount(found)) return found;
    const digits = found.replace(/\D/g, "");
    const phone = /^(?:0|62)/.test(digits) || found[0] === "+" || (/^8/.test(digits) && digits.length >= 9);
    // A date or opening hours start with a 0 too, but are short or have the
    // shape of one.
    if (/^\d{4}-\d{2}-\d{2}$/.test(found) || digits.length < 9) return found;
    return phone || digits.length >= 14 ? "[nomor]" : found;
  });
}

// "Hari ini", "Hari Sabtu", "Bulan 3": what follows makes it a time.
function isTimeWord(text, end) {
  return new RegExp("^\\s+(?:\\d|(?:" + TIME_WORDS + ")(?![\\p{L}]))", "iu").test(text.slice(end)) || /^\s*-\s*\d/.test(text.slice(end));
}

function takeNames(text, names) {
  const whole = new Set(), words = new Set(), alsoNames = new Set();
  (names || []).forEach((name) => {
    const clean = String(name || "").replace(/\s+/g, " ").trim();
    const parts = clean.split(/[^\p{L}\p{N}']+/u).filter((w) => w.length >= 3 && /\p{L}/u.test(w) && !COMMON.has(w.toLowerCase()));
    if (parts.length > 1) whole.add(clean);
    parts.forEach((w) => words.add(w));
    ALSO_NAMES.forEach((w) => { if (new RegExp("^(?:(?:" + HONORIFICS + ")\\.?\\s+)?" + w + "(?![\\p{L}])", "iu").test(clean)) alsoNames.add(w); });
  });
  // The longest first, so "Budi Santoso" goes as one.
  const all = Array.from(whole).concat(Array.from(words)).sort((a, b) => b.length - a.length);
  let out = text;
  for (let i = 0; i < all.length; i += 200) {
    out = out.replace(new RegExp("(?<![\\p{L}\\p{N}])(?:" + all.slice(i, i + 200).map(escapeRe).join("|") + ")(?![\\p{L}\\p{N}])", "giu"), "[klien]");
  }
  alsoNames.forEach((name) => {
    out = out.replace(new RegExp("(?<![\\p{L}\\p{N}])(?:" + name + "|" + name.toUpperCase() + ")(?![\\p{L}\\p{N}])", "gu"),
      (found, at) => (isTimeWord(out, at + found.length) ? found : "[klien]"));
  });
  return out;
}

// "Rina 0812..." and "Nama: Rina": a name nobody has on record yet.
function takeIntroduced(text) {
  const name = "(\\p{Lu}[\\p{L}']{2,}(?:[ ]\\p{Lu}[\\p{L}']+){0,2})";
  const keep = (found) => found.split(" ").every((w) => COMMON.has(w.toLowerCase()) || CONTACT.has(w.toLowerCase()));
  return text
    .replace(new RegExp(name + "([ ]*[-:(,/]?[ ]*)(?=\\[nomor\\])", "gu"), (found, who, gap) => (keep(who) ? found : "[klien]" + gap))
    .replace(new RegExp("((?:^|\\n|(?<![\\p{L}]))(?:nama|an\\.|a\\.n\\.|atas nama)\\s*(?:klien|pemilik|buyer|pembeli|penyewa)?\\s*[:=]?[ ]*)" + name, "giu"), (found, before, who) => (/^\p{Lu}/u.test(who) && !keep(who) ? before + "[klien]" : found));
}

function takeTitled(text) {
  const re = new RegExp("(?<![\\p{L}\\p{N}])(" + HONORIFICS + ")(\\.?\\s+)([\\p{L}']{2,})((?:\\s+\\p{Lu}[\\p{L}']+)*)", "giu");
  return text.replace(re, (found, title, gap, name, more) => {
    if (COMMON.has(name.toLowerCase())) return found;
    // The i flag also lets small letters match \p{Lu}: only real capitals
    // belong to the name.
    const kept = [];
    let inName = true;
    more.split(/(?=\s)/).filter(Boolean).forEach((word) => {
      if (inName && /^\s+\p{Lu}/u.test(word) && !COMMON.has(word.trim().toLowerCase())) return;
      inName = false;
      kept.push(word);
    });
    return title + gap + "[klien]" + kept.join("");
  });
}

function redact(value, names) {
  let text = String(value == null ? "" : value);
  text = text.replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, "[email]");
  text = takeNumbers(text);
  text = takeNames(text, names);
  text = takeTitled(text);
  text = takeIntroduced(text);
  return text.replace(/\[klien\](?:\s+\[klien\])+/g, "[klien]");
}

module.exports = { redact, COMMON, ALSO_NAMES, HONORIFICS, isTimeWord };
