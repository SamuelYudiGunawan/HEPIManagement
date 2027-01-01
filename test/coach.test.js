"use strict";

const test = require("node:test");
const assert = require("node:assert");
const coach = require("../lib/coach");

test("reads a count the way agents write it", () => {
  [["10", 10], ["sekitar 8 kali", 8], ["8-10 kali", 9], ["8 sampai 12", 10], ["lima", 5], ["biasanya sepuluh survei", 10], ["ga tentu", null], ["", null]]
    .forEach(([text, n]) => assert.strictEqual(coach.readCount(text), n, text));
});

test("reads how many of ten leads, not the ten itself", () => {
  [["3", 3], ["3 dari 10", 3], ["dari 10 lead paling 4", 4], ["10 lead jadi 2", 2], ["10", 10], ["3-4 orang", 4], ["empat dari sepuluh", 4], ["30%", 3], ["tidak tahu", null]]
    .forEach(([text, n]) => assert.strictEqual(coach.readOfTen(text), n, text));
});

test("every answer ends with one action", () => {
  assert.strictEqual(coach.withAction("Semangat.\n\nTindakan: Hubungi 3 lead.", "x"), "Semangat.\n\nTindakan: Hubungi 3 lead.");
  assert.strictEqual(coach.withAction("Semangat.\n**Tindakan:** Hubungi 3 lead.", "x"), "Semangat.\n\nTindakan: Hubungi 3 lead.");
  assert.strictEqual(coach.withAction("Semangat.", "Hubungi 5 lead."), "Semangat.\n\nTindakan: Hubungi 5 lead.");
  assert.strictEqual(coach.withAction("Semangat.\n\nTindakan:", "Hubungi 5 lead."), "Semangat.\n\nTindakan: Hubungi 5 lead.");
});

test("turns alternate and start with the agent, as some models require", () => {
  const turns = coach.toTurns([
    { role: "assistant", isi: "Halo" }, { role: "user", isi: "A" }, { role: "assistant", isi: "B" }, { role: "assistant", isi: "C" }, { role: "user", isi: "D" }
  ]);
  assert.deepStrictEqual(turns, [{ role: "user", content: "A" }, { role: "assistant", content: "B\n\nC" }, { role: "user", content: "D" }]);
});

test("reads the working days, not the hours", () => {
  [["7 hari, 8-12 jam", 7], ["5-6 hari seminggu", 6], ["enam hari, 1 hari 8 jam", 6], ["setiap hari", null], ["8 jam sehari", null], ["belum tahu", null], [undefined, null]]
    .forEach(([text, n]) => assert.strictEqual(coach.workDays(text), n, String(text)));
});

function viewOf(items, profil) {
  const all = Object.assign({}, ...["nilai", "closing", "lead", "survey", "listing"].map((name) => ({ [name]: { target: null, realisasi: 0, sisa: null, persen: null, perMinggu: null } })), items);
  const period = { label: "Januari", items: all };
  return { tahun: 2027, today: "2027-01-01", nilaiAktif: true, bulan: period, kuartal: null, setahun: period, profil: profil || {} };
}
const open = (target, perMinggu) => ({ target, realisasi: 0, sisa: target, persen: 0, perMinggu });

test("the AI gets this week's numbers ready made, rounded up", () => {
  const view = viewOf({ closing: open(2, 0.45), lead: open(63, 14.2), survey: open(25, 5.6), listing: { target: 4, realisasi: 4, sisa: 0, persen: 100, perMinggu: 0 } },
    { wawancara: { selesai: true, angka: {}, teks: { waktu: "7 hari, 8-12 jam" } } });
  const text = coach.systemPrompt(view);
  assert.match(text, /- Lead: 15 minggu ini, sekitar 3 per hari kerja/);
  assert.match(text, /- Survei: 6 minggu ini\n/);
  assert.match(text, /- Closing: 1 tiap 2 minggu/);
  assert.match(text, /- Listing baru: target bulan ini sudah tercapai/);
  // One number for each measure: the exact one would contradict the rounded one.
  assert.doesNotMatch(text, /14,2|5,6/);
});

test("a target that is not set is called that, not zero", () => {
  const text = coach.systemPrompt(viewOf({ nilai: open(2500000000, 560000000) }));
  assert.match(text, /- Lead: target belum diatur/);
  assert.doesNotMatch(text, /null|undefined|NaN/);
});

test("the AI is told not to invent offers or app features", () => {
  const text = coach.systemPrompt(viewOf({}));
  assert.match(text, /bonus, diskon, hadiah, cashback, promo/);
  assert.match(text, /tidak mengirim pesan ke klien/);
});

test("the AI is asked for a full answer, with questions first only when something is missing", () => {
  [false, true].forEach((withLeads) => {
    const text = coach.systemPrompt(viewOf({}), withLeads);
    assert.match(text, /350 sampai 650 kata/);
    assert.doesNotMatch(text, /paling banyak 150 kata|Jangan memberi daftar tips/);
    assert.match(text, /tidak menunggu pertanyaanmu dijawab/);
    // The example has to end the way every answer does.
    assert.match(text, /\nTindakan: Kirim pertanyaan "bagian mana[^\n]*\n\nDATA AGEN\n/);
  });
});

test("Claude gets the property knowledge, a spare does not, and every agent shares the first part", () => {
  const one = coach.systemParts(viewOf({}), true, true);
  const two = coach.systemParts(viewOf({ lead: open(63, 14.2) }), true, true);
  assert.strictEqual(one[0], two[0]);
  assert.notStrictEqual(one[1], two[1]);
  assert.match(one[0], /PENGETAHUAN PROPERTI/);
  assert.match(one[0], /FAKTA rumah -> MANFAAT/);
  assert.match(one[0], /5% x \(harga - Rp80 juta\)/);
  assert.match(one[1], /^DATA AGEN\n/);
  const spare = coach.systemPrompt(viewOf({}), false, false);
  assert.doesNotMatch(spare, /PENGETAHUAN PROPERTI/);
});
