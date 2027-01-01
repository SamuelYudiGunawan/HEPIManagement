"use strict";

const test = require("node:test");
const assert = require("node:assert");
const filterAi = require("../lib/filterAi");

const TEXT = "Cari Sewa\nLokasi BSB\nKamar Tidur Minimal 2 Ada AC\nKamar Mandi Minimal 2\nAda Taman dan Pohon\nAda Garasi\nFurnished\nBudget 250jt / tahun\n\nHubungi Samuel HEPI\n[nomor]";
const read = (answer, text) => filterAi.readAnswer(typeof answer === "string" ? answer : JSON.stringify(answer), text || TEXT);

test("the office's own example", () => {
  const r = read({ kategori: "Sewa", tipe: [], area: ["BSB"], hargaMax: "250jt", ktMin: 2, kmMin: 2, furnished: "Ya", lainnya: ["Ada AC", "Ada Taman dan Pohon", "Ada Garasi"] });
  assert.deepStrictEqual(r.filter, { kategori: "Sewa", area: "BSB", hargaMax: 250000000, ktMin: 2, kmMin: 2, furnished: "Ya" });
  assert.deepStrictEqual(r.lainnya, ["Ada AC", "Ada Taman dan Pohon", "Ada Garasi"]);
});

test("what the text does not say is not filled in", () => {
  const r = read({ kategori: "Jual", area: ["Tembalang"], hargaMax: "900jt", ktMin: 4, hadap: ["Utara"], furnished: "Semi" }, "cari rumah 2 kamar di BSB");
  assert.deepStrictEqual(r.filter, {});
  assert.ok(r.lainnya.some((x) => /Tembalang/.test(x)));
});

test("amounts the way agents write them", () => {
  const max = (amount, text) => read({ hargaMax: amount }, text).filter.hargaMax;
  assert.strictEqual(max("1,5 M", "budget 1,5 M"), 1500000000);
  assert.strictEqual(max("1.5M", "budget 1.5 miliar"), 1500000000);
  assert.strictEqual(max("1.500 juta", "budget 1.500 juta"), 1500000000);
  assert.strictEqual(max(250000000, "budget 250jt"), 250000000);
  const range = read({ hargaMin: "900jt", hargaMax: "850jt" }, "harga 850-900jt").filter;
  assert.deepStrictEqual([range.hargaMin, range.hargaMax], [850000000, 900000000]);
});

test("numbers in words and with separators", () => {
  assert.strictEqual(read({ ktMin: 3 }, "kamar tidur tiga").filter.ktMin, 3);
  assert.strictEqual(read({ ltMin: 1000 }, "tanah min 1.000 m2").filter.ltMin, 1000);
  assert.strictEqual(read({ ltMin: "500" }, "LT minimal 500m2").filter.ltMin, 500);
});

test("text around the JSON is ignored, values outside the lists are dropped", () => {
  const r = read("Berikut hasilnya:\n```json\n{\"kategori\":\"jual\",\"tipe\":[\"tanah\",\"Villa\"],\"ktMin\":-1}\n```", "Cari beli tanah atau villa");
  assert.deepStrictEqual(r.filter, { kategori: "Jual", tipe: "Tanah" });
  assert.deepStrictEqual(r.lainnya, ["Villa"]);
});

test("no JSON at all", () => {
  ["Maaf, saya tidak tahu", "", "[1,2]", "{rusak"].forEach((t) => assert.strictEqual(filterAi.readAnswer(t, TEXT), null));
});

test("a hidden name never ends up as an area", () => {
  assert.deepStrictEqual(read({ area: ["[klien] Grand"] }, "rumah di [klien] Grand").filter, {});
});
