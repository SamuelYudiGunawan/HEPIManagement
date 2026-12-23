"use strict";

// Text with up to 5 photos, as sent by Saran and Pengumuman. The photos go to
//   GOOGLE_DRIVE_ROOT_FOLDER_ID / <SARAN|PENGUMUMAN> / <Bulan Tahun> / <tanggal jam KODE>
// and only their Drive IDs are kept in MySQL.

const dates = require("./dates");
const drive = require("./drive");
const { isRasterImageMime } = require("./imageTypes");
const { ROOT_FOLDER_ID } = require("./config");

const MAX_PHOTOS = 5;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

// Text as typed, without control characters other than line breaks and tabs.
function cleanText(value) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
}

// foto1..foto5 from the form; a sixth means too many.
function photosFrom(files) {
  const list = [];
  for (let i = 1; i <= MAX_PHOTOS + 1; i++) {
    const buf = files && files["foto" + i];
    if (buf && buf.length) list.push({ buf, mime: String(files["foto" + i + "Mime"] || "image/jpeg").split(";")[0] || "image/jpeg" });
  }
  if (list.length > MAX_PHOTOS) throw httpError(400, "Maksimal " + MAX_PHOTOS + " foto.");
  list.forEach((p) => {
    if (!isRasterImageMime(p.mime)) throw httpError(400, "Foto harus berupa gambar (JPG, PNG, WEBP atau HEIC).");
  });
  return list;
}

function extFromMime(mime) {
  const m = String(mime || "").toLowerCase();
  if (m.indexOf("png") >= 0) return "png";
  if (m.indexOf("webp") >= 0) return "webp";
  if (m.indexOf("heic") >= 0) return "heic";
  if (m.indexOf("heif") >= 0) return "heif";
  return "jpg";
}

// A photo_ids column (JSON list of Drive file IDs).
function parseIds(value) {
  try {
    const ids = JSON.parse(String(value || "[]"));
    return Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
  } catch (e) {
    return [];
  }
}

// "2026-12-22 14.05 HPSAM": sorts by time in Drive and says who sent it.
function folderNameFor(kode, now) {
  const p = dates.partsInTz(now);
  const two = (n) => (n < 10 ? "0" : "") + n;
  return dates.ymd(now) + " " + two(p.hour) + "." + two(p.minute) + " " + kode;
}

async function createFolder(area, kode, now) {
  if (!ROOT_FOLDER_ID) throw httpError(503, "Folder Drive untuk foto belum diatur. Hubungi admin.");
  const root = await drive.getOrCreateChildFolder(ROOT_FOLDER_ID, area);
  const month = await drive.getOrCreateChildFolder(root.id, dates.currentBulanTahunFolderName());
  return (await drive.createUniqueListingFolder(month.id, folderNameFor(kode, now))).id;
}

// Side by side, so five photos take about as long as one. Shared by link
// like revision photos, so the page can show them.
function uploadPhotos(folderId, photos, prefix) {
  return Promise.all(photos.map(async (photo, i) => {
    const file = await drive.uploadFile(folderId, (prefix || "foto") + (i + 1) + "." + extFromMime(photo.mime), photo.mime, photo.buf);
    await drive.shareAnyoneReader(file.id);
    return file.id;
  }));
}

module.exports = {
  MAX_PHOTOS,
  cleanText,
  photosFrom,
  parseIds,
  createFolder,
  uploadPhotos
};
