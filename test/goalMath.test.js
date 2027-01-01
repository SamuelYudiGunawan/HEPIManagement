"use strict";

const test = require("node:test");
const assert = require("node:assert");
const math = require("../lib/goalMath");

const M = 1000000000;
const sum = (list) => list.reduce((a, b) => a + b, 0);
const months = (values, from) => values.map((nilai, i) => ({ bulan: (from || 1) + i, nilai }));
const nilaiOf = (list) => list.map((m) => m.nilai);

test("splitWhole always adds up to the total", () => {
  [[30 * M, 12], [30 * M, 11], [1, 12], [0, 12], [10000000001, 7]].forEach(([total, n]) => {
    const parts = math.splitWhole(total, new Array(n).fill(1));
    assert.strictEqual(sum(parts), total);
    assert.ok(parts.every((v) => Number.isInteger(v) && v >= 0));
  });
  assert.deepStrictEqual(math.splitWhole(30 * M, new Array(12).fill(1)), new Array(12).fill(2.5 * M));
});

test("splitWhole follows the weights, and splits evenly when they are all zero", () => {
  assert.deepStrictEqual(math.splitWhole(10, [1, 3, 1]), [2, 6, 2]);
  assert.deepStrictEqual(math.splitWhole(9, [0, 0, 0]), [3, 3, 3]);
  assert.deepStrictEqual(math.splitWhole(5, [1, 0, 1])[1], 0);
});

test("lowering a month moves the difference to the months after it", () => {
  const out = math.moveNilai(months(new Array(12).fill(2.5 * M)), [3], 2 * M, 1);
  assert.strictEqual(sum(nilaiOf(out)), 30 * M);
  assert.strictEqual(out[2].nilai, 2 * M);
  assert.deepStrictEqual(nilaiOf(out).slice(0, 2), [2.5 * M, 2.5 * M]);
  assert.ok(nilaiOf(out).slice(3).every((v) => v > 2.5 * M));
});

test("raising a month takes from the months after it, never below zero", () => {
  const out = math.moveNilai(months([1, 1, 1].map((v) => v * M)), [1], 2.5 * M, 1);
  assert.strictEqual(sum(nilaiOf(out)), 3 * M);
  assert.ok(nilaiOf(out).every((v) => v >= 0));
  assert.throws(() => math.moveNilai(months([M, M, M]), [1], 4 * M, 1), /melebihi/);
});

test("the last month gives its difference to earlier months that are still open", () => {
  const out = math.moveNilai(months(new Array(12).fill(M)), [12], 2 * M, 11);
  assert.strictEqual(sum(nilaiOf(out)), 12 * M);
  assert.strictEqual(out[10].nilai, 0);
  assert.deepStrictEqual(nilaiOf(out).slice(0, 10), new Array(10).fill(M));
  assert.throws(() => math.moveNilai(months(new Array(12).fill(M)), [12], 2 * M, 12), /tidak ada bulan lain/);
});

test("months gone by keep their value when a quarter is changed", () => {
  const out = math.moveNilai(months(new Array(12).fill(M)), [1, 2, 3], 5 * M, 2);
  assert.strictEqual(out[0].nilai, M);
  assert.strictEqual(out[1].nilai + out[2].nilai, 4 * M);
  assert.strictEqual(sum(nilaiOf(out)), 12 * M);
  assert.throws(() => math.moveNilai(months(new Array(12).fill(M)), [1, 2, 3], 0.5 * M, 2), /sudah lewat/);
  assert.throws(() => math.moveNilai(months(new Array(12).fill(M)), [1], 0, 2), /sudah lewat/);
});

test("spreadCount sets a period's total over its open months", () => {
  const list = [1, 2, 3].map((bulan) => ({ bulan, lead: bulan === 1 ? 10 : null }));
  const out = math.spreadCount(list, "lead", [1, 2, 3], 30, 2);
  assert.deepStrictEqual(out.map((m) => m.lead), [10, 10, 10]);
  assert.throws(() => math.spreadCount(list, "lead", [1, 2, 3], 5, 2), /sudah lewat/);
});

test("derive works back from the value to closings, surveys and leads", () => {
  const list = months(new Array(12).fill(2.5 * M));
  const out = math.derive(list, { rataNilai: 1.5 * M, surveiPerClosing: 10, surveiPer10Lead: 4, listingPerBulan: 4 }, 1);
  assert.strictEqual(sum(out.map((m) => m.closing)), 20);
  assert.strictEqual(sum(out.map((m) => m.survey)), 200);
  assert.strictEqual(sum(out.map((m) => m.lead)), 500);
  assert.strictEqual(sum(out.map((m) => m.listing)), 48);
  assert.strictEqual(sum(nilaiOf(out)), 30 * M);
});

test("derive leaves months gone by alone", () => {
  const list = months([M, M, M]).map((m) => Object.assign(m, { closing: null }));
  const out = math.derive(list, { rataNilai: M, surveiPerClosing: 5, surveiPer10Lead: 5, listingPerBulan: 2 }, 2);
  assert.strictEqual(out[0].closing, null);
  assert.strictEqual(out[1].closing + out[2].closing, 2);
});

test("progress: what is left and what that means per week", () => {
  const p = math.progress({ target: 30, realisasi: 10, from: "2027-01-01", to: "2027-01-31", today: "2027-01-18" });
  assert.strictEqual(p.sisa, 20);
  assert.strictEqual(p.persen, 33);
  assert.strictEqual(p.perMinggu, 10);
  assert.strictEqual(p.tercapai, false);
});

test("progress near the end never asks for more per week than is left", () => {
  const p = math.progress({ target: 10, realisasi: 4, from: "2027-01-01", to: "2027-01-31", today: "2027-01-30" });
  assert.strictEqual(p.perMinggu, 6);
});

test("progress: reached, no target, over, and not started", () => {
  const range = { from: "2027-01-01", to: "2027-01-31" };
  const done = math.progress(Object.assign({ target: 5, realisasi: 7, today: "2027-01-10" }, range));
  assert.deepStrictEqual([done.sisa, done.persen, done.perMinggu, done.tercapai], [0, 140, 0, true]);
  const none = math.progress(Object.assign({ target: null, realisasi: 7, today: "2027-01-10" }, range));
  assert.deepStrictEqual([none.sisa, none.persen, none.perMinggu, none.tercapai], [null, null, null, false]);
  const over = math.progress(Object.assign({ target: 5, realisasi: 2, today: "2027-02-10" }, range));
  assert.deepStrictEqual([over.sisa, over.perMinggu], [3, null]);
  const zero = math.progress(Object.assign({ target: 0, realisasi: 0, today: "2027-01-10" }, range));
  assert.deepStrictEqual([zero.persen, zero.sisa, zero.tercapai], [100, 0, true]);
  const later = math.progress({ target: 28, realisasi: 0, from: "2027-02-01", to: "2027-02-28", today: "2027-01-10" });
  assert.strictEqual(later.perMinggu, 7);
});

test("closing corrections below zero do not break the numbers", () => {
  const p = math.progress({ target: 5, realisasi: -1, from: "2027-01-01", to: "2027-01-31", today: "2027-01-01" });
  assert.strictEqual(p.persen, 0);
  assert.strictEqual(p.sisa, 6);
});

test("parseRupiah reads what agents type", () => {
  [["30 M", 30 * M], ["1,5 M", 1.5 * M], ["1.5 miliar", 1.5 * M], ["850 juta", 850000000], ["850jt", 850000000],
    ["Rp1.500.000.000", 1.5 * M], ["1500000000", 1.5 * M], ["sekitar 1,2 M", 1.2 * M], ["2 milyar", 2 * M]]
    .forEach(([text, value]) => assert.strictEqual(math.parseRupiah(text), value, text));
  ["", "banyak", "30", "1,5", "-5 M"].forEach((text) => assert.strictEqual(math.parseRupiah(text), null, text));
});
