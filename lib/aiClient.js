"use strict";

// Talks to an AI provider with the OpenAI chat format (Cloudflare Workers AI,
// Groq, OpenRouter, DeepSeek and others). Everything comes from the
// environment, so changing provider needs no change here:
//
//   AI_BASE_URL, AI_MODEL, AI_API_KEY              the main provider
//   AI_FALLBACK_BASE_URL, _MODEL, _API_KEY         used when that one is out of
//                                                  quota, busy or down
//   AI_EXTRA_JSON, AI_FALLBACK_EXTRA_JSON          more request fields, for
//                                                  example to think less
//
// The keys stay in this file: they are never logged, and never part of an
// error or an answer.

// A provider that is out of quota is left alone for this long, then asked
// again (a daily quota comes back, or somebody tops up).
const QUOTA_PAUSE_MS = 15 * 60 * 1000;
const MAX_TOKENS = 1200;

const MESSAGES = {
  AI_KUOTA: "Kuota AI sudah habis untuk saat ini. Kuota harian biasanya terisi lagi jam 07.00 WIB. Target kamu tetap bisa dibuka seperti biasa.",
  AI_RAMAI: "AI sedang ramai. Coba lagi sekitar satu menit lagi.",
  AI_SETELAN: "AI belum diatur dengan benar di server. Kabari HPSAM.",
  AI_GANGGUAN: "AI sedang tidak bisa dihubungi. Coba lagi sebentar."
};

const pausedUntil = {};

function aiError(code) {
  const err = new Error(MESSAGES[code]);
  err.code = code;
  // Below 500: the site hides the text of server errors.
  err.statusCode = code === "AI_KUOTA" || code === "AI_RAMAI" ? 429 : 409;
  return err;
}

function env(name) {
  return String(process.env[name] || "").trim();
}

function extraOf(name) {
  try {
    const value = JSON.parse(env(name) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (err) {
    return {};
  }
}

function providers() {
  return [["utama", "AI_"], ["cadangan", "AI_FALLBACK_"]].map(([name, prefix]) => ({
    name,
    url: env(prefix + "BASE_URL").replace(/\/+$/, ""),
    model: env(prefix + "MODEL"),
    key: env(prefix + "API_KEY"),
    extra: extraOf(prefix + "EXTRA_JSON")
  })).filter((p) => p.url && p.model && p.key);
}

function ready() {
  return providers().length > 0;
}

// 402 is always an empty balance. 429 is used both for "too fast" and for
// "nothing left today": the text tells them apart.
function failure(status, text) {
  if (status === 402) return "AI_KUOTA";
  if (status === 429) {
    return /per day|daily|neurons|\((?:RPD|TPD)\)|quota|free allocation|free-models-per-day|insufficient|credit/i.test(text) ? "AI_KUOTA" : "AI_RAMAI";
  }
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422) return "AI_SETELAN";
  return "AI_GANGGUAN";
}

function cleanText(value) {
  return String(value || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "").trim();
}

async function ask(provider, messages, options) {
  const timeout = Math.max(100, Number(env("AI_TIMEOUT_MS")) || 20000);
  let status = 0, raw = "";
  try {
    const response = await fetch(provider.url + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: "Bearer " + provider.key },
      body: JSON.stringify(Object.assign({ model: provider.model, messages, max_tokens: MAX_TOKENS, temperature: 0.6, stream: false }, options, provider.extra)),
      signal: AbortSignal.timeout(timeout)
    });
    status = response.status;
    raw = await response.text();
  } catch (err) {
    return { code: "AI_GANGGUAN", status: 0 };
  }
  if (status !== 200) return { code: failure(status, raw), status };
  let text = "";
  try {
    text = cleanText(JSON.parse(raw).choices[0].message.content);
  } catch (err) {
    return { code: "AI_GANGGUAN", status };
  }
  return text ? { text } : { code: "AI_GANGGUAN", status };
}

// The answer, and whether the fallback gave it. Throws one of MESSAGES.
// options: request fields for this question only, such as temperature.
async function chat(messages, log, options) {
  const list = providers();
  if (!list.length) throw aiError("AI_SETELAN");
  const codes = [];
  for (const provider of list) {
    if (pausedUntil[provider.name] > Date.now()) {
      codes.push("AI_KUOTA");
      continue;
    }
    const result = await ask(provider, messages, options);
    if (result.text) return { text: result.text, cadangan: provider.name === "cadangan" };
    if (log) log.warn({ provider: provider.name, status: result.status, reason: result.code }, "Coach AI: provider did not answer");
    if (result.code === "AI_KUOTA") pausedUntil[provider.name] = Date.now() + QUOTA_PAUSE_MS;
    codes.push(result.code);
  }
  // The most hopeful reason: when one is only busy, trying again soon helps.
  throw aiError(["AI_RAMAI", "AI_GANGGUAN", "AI_KUOTA", "AI_SETELAN"].find((code) => codes.indexOf(code) >= 0));
}

module.exports = { ready, chat };
