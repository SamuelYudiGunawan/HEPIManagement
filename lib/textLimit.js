"use strict";

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

// Rejects oversized input with a readable message instead of silently
// cutting text the agent typed.
function assertMaxLength(value, max, label) {
  const length = String(value == null ? "" : value).length;
  if (length > max) {
    throw badRequest(label + " terlalu panjang (" + length.toLocaleString("id-ID")
      + " karakter, maksimal " + max.toLocaleString("id-ID") + ").");
  }
}

module.exports = { assertMaxLength, badRequest };
