"use strict";

// Photo uploads and the listing photo endpoints accept ordinary raster
// images only. SVG is an "image/*" type too, but it can carry script, and
// these files are served from the app's own domain.
const RASTER_IMAGE_RE = /^image\/(jpeg|jpg|pjpeg|png|webp|gif|heic|heif|avif|bmp)$/i;

function isRasterImageMime(mime) {
  return RASTER_IMAGE_RE.test(String(mime || "").split(";")[0].trim());
}

module.exports = { isRasterImageMime };
