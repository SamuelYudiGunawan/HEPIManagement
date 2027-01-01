"use strict";

const test = require("node:test");
const assert = require("node:assert");
const parser = require("../lib/parser");
const listing = require("../lib/listingAi");

const AGENT = { kode: "AAA", nama: "Rani", hp: "081200000000" };
const EMPTY = { kategori: "", tipe: "", daerah: "", harga: "", nego: false, luasTanah: "", luasBangunan: "", kamarTidur: "", kamarMandi: "", listrik: "", air: "", sertifikat: "", hadap: "", furnished: "", garasi: "", carport: "", lainnya: [] };
const answer = (more) => Object.assign({}, EMPTY, more);

test("loose notes become a narrative the site reads back the same", () => {
  const text = "dijual rumah banyumanik lt 120 lb 90 kt 3 km 2 shm hadap timur carport 1 pdam listrik 2200 harga 1,5M nego, dekat tol";
  const { fields } = listing.mergeFields(answer({ kategori: "Jual", tipe: "Rumah", daerah: "banyumanik", harga: "1,5 M", nego: true, luasTanah: "120", luasBangunan: "90", kamarTidur: "3", kamarMandi: "2", listrik: "2200", air: "pdam", sertifikat: "shm", hadap: "Timur", carport: "1" }), text);
  assert.deepStrictEqual(listing.missing(fields), []);
  const { narasi, sisa } = listing.build(fields, ["dekat tol"], AGENT);
  assert.deepStrictEqual(sisa, []);
  const back = parser.readListingFields_(narasi);
  assert.deepStrictEqual([back.kategori, back.tipe, back.daerah, back.luasTanah, back.luasBangunan, back.kamarTidur, back.kamarMandi, back.hadap, back.nego], ["Jual", "Rumah", "Banyumanik", "120", "90", "3", "2", "Timur", true]);
  assert.strictEqual(parser.extractData(narasi, "", "", {}).harga, 1500000000);
  assert.ok(narasi.includes("dekat tol"));
});

test("what the notes do not say is not taken over", () => {
  const text = "rumah di Tembalang 900jt";
  const { fields, copied } = listing.mergeFields(answer({ kategori: "Jual", tipe: "Ruko", daerah: "Banyumanik", harga: "800jt", luasTanah: "150", sertifikat: "SHM", hadap: "Timur", furnished: "Ya" }), text);
  assert.strictEqual(fields.tipe, "Rumah");
  assert.notStrictEqual(fields.daerah, "Banyumanik");
  assert.ok(!/800/.test(fields.harga));
  assert.deepStrictEqual([fields.luasTanah, fields.sertifikat, fields.hadap], ["", "", ""]);
  assert.deepStrictEqual(listing.missing(fields)[0], "dijual atau disewakan");
  assert.strictEqual(copied("dekat kampus"), false);
});

test("an extra that changes what the site reads is left out and named", () => {
  const fields = { kategori: "Jual", tipe: "Rumah", daerah: "Tembalang", harga: "900jt", luasTanah: "100" };
  const { narasi, sisa } = listing.build(fields, ["Dekat kampus", "Harga lama 1,2 M", "Luas Bangunan 200 m²"], AGENT);
  assert.ok(narasi.includes("\nDekat kampus\n"));
  assert.deepStrictEqual(sisa, ["Harga lama 1,2 M", "Luas Bangunan 200 m²"]);
  assert.strictEqual(parser.extractData(narasi, "", "", {}).harga, 900000000);
});
