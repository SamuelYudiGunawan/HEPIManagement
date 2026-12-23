"use strict";

// Peta Listing: looks up a point on the map for every area text that has none
// yet, all in one go (the 10-minute cron does the same, about 20 areas at a
// time). At one or more requests a second to OpenStreetMap, a few hundred
// areas take several minutes. Stopping halfway is fine: what was found is
// already saved, and the next run goes on from there.
//
//   npm run geocode:areas              areas without a point yet
//   npm run geocode:areas -- --retry   also the ones not found before
//
// Only reads listings and only writes hepi_area_geo. Points placed by hand on
// the map are never changed.

try { require("dotenv").config(); } catch (e) {}

const areaGeo = require("../lib/areaGeo");
const db = require("../lib/db");
const extraDb = require("../lib/extraDb");
const supportDb = require("../lib/supportDb");

async function main() {
  if (process.argv.includes("--help")) {
    console.log("npm run geocode:areas              area yang belum punya titik");
    console.log("npm run geocode:areas -- --retry   coba lagi juga area yang dulu tidak ketemu");
    return;
  }
  const schema = await extraDb.ensureSchema();
  if (!schema.ok) throw new Error("Butuh MySQL: atur LISTING_STORAGE, APP_DATA_STORAGE atau ACTIVITY_STORAGE ke mysql, dan MYSQL_*.");
  await supportDb.ensureSchema();
  const result = await areaGeo.fill({
    retryAll: process.argv.includes("--retry"),
    onArea(area, point, now) {
      console.log((point ? "ketemu       " : "tidak ketemu ") + area.text + " (" + area.total + " listing)  sisa " + now.left);
    }
  });
  if (result.skipped) {
    console.log("Pencarian lain sedang jalan (cron). Coba lagi sebentar lagi.");
    return;
  }
  console.log("Selesai: " + result.found + " area ketemu, " + result.notFound + " tidak ketemu.");
  if (result.notFound) console.log("Yang tidak ketemu muncul di Peta > Tanpa lokasi; HPSAM/HPELS bisa menaruh titiknya sendiri.");
}

main().then(() => db.closePool ? db.closePool() : null).then(() => process.exit(0)).catch((err) => {
  console.error("Gagal: " + (err && err.message ? err.message : err));
  process.exit(1);
});
