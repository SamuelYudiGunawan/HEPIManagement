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
