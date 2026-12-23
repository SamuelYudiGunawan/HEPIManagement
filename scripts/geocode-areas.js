"use strict";

// Peta Listing: how much of the map is filled, and the same slow lookup the
// site does by itself (3 questions a minute to OpenStreetMap, the busiest areas
// first). Nobody has to run this: while the site is busy with it, the script
// only shows how far it is. Stopping halfway is fine: what was found is already
// saved.
//
//   npm run geocode:areas              progress, and areas without a point yet
//   npm run geocode:areas -- --retry   also the ones not found before
//
// Only reads listings and only writes hepi_area_geo. Points placed by hand on
// the map are never changed.

try { require("dotenv").config(); } catch (e) {}

const areaGeo = require("../lib/areaGeo");
const dates = require("../lib/dates");
const db = require("../lib/db");
const extraDb = require("../lib/extraDb");
const supportDb = require("../lib/supportDb");

function timeText(value) {
  const at = new Date(value);
  const p = dates.partsInTz(at);
  const two = (n) => (n < 10 ? "0" : "") + n;
  return dates.longDay(dates.ymd(at)) + " pukul " + two(p.hour) + "." + two(p.minute) + " WIB";
}

function showProgress(p) {
  const share = p.listings ? Math.floor(p.listingsWithPoint * 100 / p.listings) : 0;
  console.log("Peta terisi " + share + "%: " + p.listingsWithPoint + " dari " + p.listings + " listing punya titik.");
  console.log(p.withPoint + " area punya titik, " + p.notFound + " tidak ketemu, " + p.waiting + " masih antre.");
}

function showPause(until, status) {
  console.log("OpenStreetMap sedang membatasi permintaan" + (status ? " (kode " + status + ")" : "") + ", jadi pencarian berhenti dulu.");
  console.log("Situs melanjutkan sendiri setelah " + timeText(until) + ". Tidak perlu menjalankan script ini lagi.");
}

async function main() {
  if (process.argv.includes("--help")) {
    console.log("npm run geocode:areas              lihat kemajuan, dan cari area yang belum punya titik");
    console.log("npm run geocode:areas -- --retry   coba lagi juga area yang dulu tidak ketemu");
    return;
  }
  const schema = await extraDb.ensureSchema();
  if (!schema.ok) throw new Error("Butuh MySQL: atur LISTING_STORAGE, APP_DATA_STORAGE atau ACTIVITY_STORAGE ke mysql, dan MYSQL_*.");
  await supportDb.ensureSchema();
  showProgress(await areaGeo.progress());

  let result;
  try {
    result = await areaGeo.fill({
      retryAll: process.argv.includes("--retry"),
      onStart(state) {
        if (state.copied) console.log(state.copied + " area langsung dapat titik dari area dengan nama yang sama.");
        if (state.left && !state.pausedUntil && !state.off) {
          console.log("\nMencari " + state.left + " area, pelan-pelan sesuai aturan OpenStreetMap. Boleh dihentikan kapan saja (Ctrl+C):");
          console.log("situs melanjutkannya sendiri lewat cron.\n");
        }
      },
      onArea(area, point, now) {
        console.log((point ? "ketemu       " : "tidak ketemu ") + area.text + " (" + area.total + " listing)  sisa " + now.left);
      }
    });
  } catch (err) {
    if (!err.refused) throw err;
    const { pause } = await areaGeo.progress();
    console.log("");
    if (pause) showPause(pause.until, pause.note);
    if (err.reply) console.log("Balasan mereka: " + err.reply);
    return;
  }
  if (result.busy) {
    console.log("\nSitus sedang mengisinya sendiri di latar belakang. Tidak perlu menjalankan script ini.");
    return;
  }
  if (result.pausedUntil) {
    console.log("");
    showPause(result.pausedUntil, result.reason);
    return;
  }
  if (result.off) {
    console.log("\nPencarian sedang dimatikan (GEOCODER_URL=off di .env). Titik yang sudah ada tetap dipakai.");
    return;
  }
  if (!result.looked && !result.copied && !result.left) {
    console.log("\nTidak ada lagi yang perlu dicari.");
    return;
  }
  console.log("\nSelesai: " + (result.found + result.copied) + " area dapat titik, " + result.notFound + " tidak ketemu, " + result.left + " masih antre.");
  if (result.notFound) console.log("Yang tidak ketemu muncul di Peta > Tanpa lokasi; HPSAM/HPELS bisa menaruh titiknya sendiri.");
}

main().then(() => db.closePool()).then(() => process.exit(0)).catch((err) => {
  console.error("Gagal: " + (err && err.message ? err.message : err));
  process.exit(1);
});
