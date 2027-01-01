"use strict";

// What an agent reads when an AI feature cannot answer. Shared by the Claude
// client (lib/claudeClient.js) and the other providers (lib/aiClient.js).

const MESSAGES = {
  // The office's own prepaid balance or spending limit at Anthropic.
  AI_SALDO: "Saldo AI kantor sedang habis. Kabari HPSAM. Menu lain tetap bisa dipakai seperti biasa.",
  // The free daily quota of a provider such as Cloudflare or Groq.
  AI_KUOTA: "Kuota AI sudah habis untuk saat ini. Kuota harian biasanya terisi lagi jam 07.00 WIB. Target kamu tetap bisa dibuka seperti biasa.",
  AI_RAMAI: "AI sedang ramai. Coba lagi sekitar satu menit lagi.",
  AI_SETELAN: "AI belum diatur dengan benar di server. Kabari HPSAM.",
  AI_GANGGUAN: "AI sedang tidak bisa dihubungi. Coba lagi sebentar.",
  AI_TOLAK: "AI tidak bisa menjawab ini. Coba tulis dengan cara lain."
};
// The most hopeful reason first: when one provider is only busy, trying again
// soon helps.
const ORDER = ["AI_RAMAI", "AI_GANGGUAN", "AI_KUOTA", "AI_SALDO", "AI_SETELAN"];
const LIMITS = ["AI_SALDO", "AI_KUOTA", "AI_RAMAI"];

function aiError(code) {
  const err = new Error(MESSAGES[code]);
  err.code = code;
  // Below 500: the site hides the text of server errors.
  err.statusCode = LIMITS.indexOf(code) >= 0 ? 429 : 409;
  return err;
}

function bestOf(codes) {
  return ORDER.find((code) => codes.indexOf(code) >= 0) || "AI_GANGGUAN";
}

// No answer because of a balance, a quota or a rate limit.
function isLimit(err) {
  return !!err && LIMITS.indexOf(err.code) >= 0;
}

module.exports = { aiError, bestOf, isLimit };
