"use strict";

const test = require("node:test");
const assert = require("node:assert");
const buyer = require("../lib/buyer");

const LEAD = { id: 7, nama: "Andi", kebutuhan: "sewa", tipe: "Rumah", area: "BSB, Ngaliyan", budgetMin: null, budgetMax: 250000000, kamarTidur: "2", kamarMandi: "2", ltMin: null, furnished: "Ya", kriteria: "Ada AC\nAda garasi", catatan: "istri dokter" };

test("a lead's wishes become a need, without the private note", () => {
  const need = buyer.needFromLead(LEAD);
  assert.deepStrictEqual(need, {
    leadId: 7, nama: "Andi", kategori: "Sewa", tipe: "Rumah", area: "BSB, Ngaliyan", hargaMin: null, hargaMax: 250000000,
    ltMin: null, ktMin: 2, kmMin: 2, furnished: "Ya", catatan: "Ada AC, Ada garasi"
  });
});

test("says what a lead still needs before it can become a need", () => {
  assert.strictEqual(buyer.missingForNeed(buyer.needFromLead(LEAD)), "");
  assert.match(buyer.missingForNeed(buyer.needFromLead(Object.assign({}, LEAD, { kebutuhan: "" }))), /Beli atau Sewa/);
  assert.match(buyer.missingForNeed(buyer.needFromLead({ id: 1, nama: "A", kebutuhan: "beli" })), /area, tipe, atau budget maksimal/);
});

test("a type or a room count that Kebutuhan Buyer does not know is left out", () => {
  const need = buyer.needFromLead(Object.assign({}, LEAD, { tipe: "Villa", kamarTidur: "banyak", kamarMandi: "2+1" }));
  assert.deepStrictEqual([need.tipe, need.ktMin, need.kmMin], ["", null, 2]);
});
