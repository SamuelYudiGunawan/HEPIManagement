"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { fakeClaude, message } = require("./helpers/fakeClaude");
const fakeDb = require("./helpers/fakeDb");
const agents = require("../lib/agents");
const dashboard = require("../lib/dashboard");
const dashboardAi = require("../lib/dashboardAi");
const revision = require("../lib/revision");
const revisionAi = require("../lib/revisionAi");

test("revision: 'sesuai' needs a quote that is in the narrative, photos are never decided", () => {
  const got = revisionAi.readItems({ butir: [
    { permintaan: "Tambah dekat tol", hasil: "sesuai", bukti: "Dekat tol", alasan: "Ada" }, { permintaan: "Tambah kolam", hasil: "sesuai", bukti: "Ada kolam", alasan: "Ada" },
    { permintaan: "Hapus kata nego", hasil: "sesuai", bukti: "", alasan: "Tidak ada" }, { permintaan: "Ganti foto depan", hasil: "sesuai", bukti: "Dekat tol", alasan: "x" }, { permintaan: "Ubah garasi", hasil: "belum", bukti: "", alasan: "Belum" }
  ] }, "Dijual Rumah di A\nDekat tol");
  assert.deepStrictEqual(got.map((x) => x.hasil), ["sesuai", "cek", "cek", "cek", "belum"]);
});

test("revision: fields are compared without the AI, and only for an editor", async (t) => {
  const claude = await fakeClaude(t);
  fakeDb.setup(t, { hepi_ai_usage: [] }, { ADM: { kode: "ADM", status: "admin" }, AAA: { kode: "AAA", status: "agen" } });
  const before = [revision.requestToCheck, agents.requireListingEditor];
  t.after(() => { [revision.requestToCheck, agents.requireListingEditor] = before; });
  agents.requireListingEditor = async (code) => { if (code !== "ADM") throw Object.assign(new Error("x"), { statusCode: 403 }); return { kode: "ADM", status: "admin" }; };
  const perubahan = [{ field: "harga", label: "Harga", nilaiBaru: "900 juta" }];
  revision.requestToCheck = async () => ({ kodeAgen: "AAA", catatan: "", feedback: "", adaFoto: true, fields: perubahan, perubahan });
  const { butir } = await revisionAi.check("ADM", { revisionId: "R1", narasi: "Dijual Rumah di A\n\nHarga 950 juta" });
  assert.deepStrictEqual(butir.map((x) => x.hasil), ["belum", "cek"]);
  assert.strictEqual(claude.bodies.length, 0);
  await assert.rejects(revisionAi.check("AAA", { revisionId: "R1", narasi: "x" }), (err) => err.statusCode === 403);
});

function board() {
  const month = (key, label, closing) => ({
    key, label, listing: { baru: 12, sold: 2, tersewa: 1, aktif: 80, hot: 3 }, totals: { closing, survey: 20, konten: 5, posting: 9, skor: 100 }, lulus: 1, meetings: 4,
    agents: [["AAA", "Budi Santoso", 50, true], ["BBB", "Sinta Dewi", 40, true], ["CCC", "Joko", 30, true], ["DDD", "Rina Wati", 4, false]]
      .map(([kode, nama, skor, lulus]) => ({ kode, nama, skor, listing: 2, survey: 3, closing: 1, lulus, kurang: lulus ? null : { listing: 3, posting: 7 } }))
  });
  return {
    today: "2027-01-10", sameDay: "2026-12-10", months: [month("2026-11", "November 2026", 3), month("2026-12", "Desember 2026", 4), month("2027-01", "Januari 2027", 6)],
    same: { listing: { baru: 8, sold: 1, tersewa: 0 }, totals: { closing: 5 }, lulus: 0 }, lastFilled: { AAA: "2027-01-10", DDD: "" }, names: { DDD: "Rina Wati" },
    review: { form: { waiting: 2 }, revisi: { waiting: 0 } }, leads: null
  };
}

test("dashboard: numbers only, agents as numbers, and no point with a number of its own", async (t) => {
  const claude = await fakeClaude(t);
  const db = fakeDb.setup(t, { hepi_ai_usage: [] }, { HPSAM: { kode: "HPSAM" }, AAA: { kode: "AAA" } });
  const before = dashboard.page;
  dashboard.page = async () => board();
  t.after(() => { dashboard.page = before; });
  claude.replies = [message(JSON.stringify({ poin: ["Closing 6, naik 1 dari tanggal yang sama bulan lalu.", "Penjualan naik 20%.", "Ada 77 lead baru.", "Bantu Agen 4, kurang 3 listing.", "Agen 9 hebat.", "Salah satu langkah: temui Agen 1."] }))];
  const { poin } = await dashboardAi.summary("HPSAM", { bulan: "2027-01" });
  assert.deepStrictEqual(poin, ["Closing 6, naik 1 dari tanggal yang sama bulan lalu.", "Bantu Rina Wati, kurang 3 listing.", "Salah satu langkah: temui Budi Santoso."]);
  ["Budi", "Sinta", "Joko", "Rina", "AAA", "DDD"].forEach((name) => assert.ok(!claude.sent().includes(name), name));
  // The same numbers are not paid for twice.
  await dashboardAi.summary("HPSAM", { bulan: "2027-01" });
  assert.strictEqual(claude.bodies.length, 1);
  assert.strictEqual(db.tables.hepi_ai_usage.length, 1);
  await assert.rejects(dashboardAi.summary("HPSAM", { bulan: "2026-11" }), (err) => err.statusCode === 400);
  await assert.rejects(dashboardAi.summary("AAA", { bulan: "2027-01" }), (err) => err.statusCode === 403);
});
