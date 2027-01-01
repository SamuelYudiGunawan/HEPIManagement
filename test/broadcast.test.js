"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "static", "js", "broadcast.js"), "utf8"), { window });
const B = window.hepiBroadcast;
const AGENT = { nama: "Samuel", hp: "0819-0909-0605", contactTemplate: "Survey dan info\n#rumahsemarang" };
const CONTACT = "Hubungi Samuel HEPI\n081909090605";

test("a rental like the office writes it", () => {
  assert.strictEqual(B.text({
    nama: "Andi", hp: "08123", catatan: "rahasia", kebutuhan: "sewa", tipe: "", area: "BSB", kamarTidur: "2", kamarMandi: "2",
    furnished: "Ya", kriteria: "Ada AC\nAda Taman dan Pohon\n\nAda Garasi", budgetMax: 250000000
  }, AGENT), [
    "Cari Sewa", "", "Lokasi BSB", "Kamar Tidur Minimal 2", "Kamar Mandi Minimal 2", "Ada AC", "Ada Taman dan Pohon", "Ada Garasi",
    "Furnished", "Budget 250jt / tahun", "", CONTACT
  ].join("\n"));
});

test("land to buy, with only what is filled in", () => {
  assert.strictEqual(B.text({ kebutuhan: "beli", tipe: "Tanah", ltMin: 500, kriteria: "Lokasi ramai" }, AGENT),
    "Cari Beli Tanah\n\nLuas Tanah Minimal 500 m²\nLokasi ramai\n\n" + CONTACT);
});

test("budgets: a range, only a minimum, miliar, and no year for buying or a kost", () => {
  const last = (lead) => B.text(lead, AGENT).split("\n\n")[1];
  assert.strictEqual(last({ kebutuhan: "beli", budgetMin: 1000000000, budgetMax: 1500000000 }), "Budget 1M - 1,5M");
  assert.strictEqual(last({ kebutuhan: "beli", budgetMin: 850000000 }), "Budget mulai 850jt");
  assert.strictEqual(last({ kebutuhan: "sewa", tipe: "Kost", budgetMax: 2500000 }), "Budget 2,5jt");
});

test("closes with the agent's name and number only", () => {
  const end = (agent) => B.text({ kebutuhan: "beli", tipe: "Rumah" }, agent);
  assert.strictEqual(end(AGENT), "Cari Beli Rumah\n\n" + CONTACT);
  assert.strictEqual(end({ nama: "Samuel HEPI", hp: "+62 819 0909 0605" }), "Cari Beli Rumah\n\n" + CONTACT);
  assert.strictEqual(end({ agentCode: "HPRIN" }), "Cari Beli Rumah\n\nHubungi HPRIN HEPI");
});

test("warns when the text gives the buyer away", () => {
  const lead = { nama: "Andi Wijaya", hp: "0812-3456-7890" };
  assert.strictEqual(B.leaks("Cari Sewa\nLokasi BSB", lead), "");
  assert.match(B.leaks("Buyer andi wijaya cari rumah", lead), /nama/);
  assert.match(B.leaks("WA buyer +62 812 3456 7890", lead), /nomor HP/);
});
