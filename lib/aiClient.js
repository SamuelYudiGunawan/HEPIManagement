"use strict";

// The chat behind Coach AI and "Isi filter". Claude answers when
// ANTHROPIC_API_KEY is set (lib/claudeClient.js); the providers below, which
// use the OpenAI chat format (Cloudflare Workers AI, Groq, OpenRouter and
// others), are then only the spare. Without that key they work as before:
//
//   AI_BASE_URL, AI_MODEL, AI_API_KEY              the main provider
//   AI_FALLBACK_BASE_URL, _MODEL, _API_KEY         used when that one is out of
//                                                  quota, busy or down
//   AI_EXTRA_JSON, AI_FALLBACK_EXTRA_JSON          more request fields, for
//                                                  example to think less
//
// Nothing from Leads or Jadwal Survey may go to a spare: see `spare` in chat().
//
// The keys stay in this file: they are never logged, and never part of an
// error or an answer.

const claude = require("./claudeClient");
const { aiError, bestOf } = require("./aiErrors");

// A provider that is out of quota is left alone for this long, then asked
// again (a daily quota comes back, or somebody tops up).
const QUOTA_PAUSE_MS = 15 * 60 * 1000;
const MAX_TOKENS = 2500;

const pausedUntil = {};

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
  return claude.ready() || providers().length > 0;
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

// The answer, and whether a spare gave it. Throws one of aiErrors.
//   options  request fields of the OpenAI format for this question only, such
//            as temperature (Claude does not take that one)
//   extra    for Claude: effort, schema, tools, runTool, timeoutMs, onUsage.
//            spare: a function that gives the messages a spare may have, or
//            null for none; without it a spare gets the same messages.
async function chat(messages, log, options, extra) {
  extra = extra || {};
  const list = providers(), codes = [];
  const first = claude.ready();
  if (!first && !list.length) throw aiError("AI_SETELAN");
  if (first) {
    try {
      const result = await claude.ask(Object.assign({}, extra, {
        system: messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n"),
        messages: messages.filter((m) => m.role !== "system")
      }), log);
      return { text: result.text, cadangan: false };
    } catch (err) {
      if (!err.code || err.code === "AI_TOLAK") throw err;
      codes.push(err.code);
      if (extra.onFailure) extra.onFailure(err);
    }
  }
  const spare = extra.spare ? extra.spare() : messages;
  if (!spare) throw aiError(bestOf(codes));
  for (const provider of list) {
    if (pausedUntil[provider.name] > Date.now()) {
      codes.push("AI_KUOTA");
      continue;
    }
    const result = await ask(provider, spare, options);
    if (result.text) return { text: result.text, cadangan: first || provider.name === "cadangan" };
    if (log) log.warn({ provider: provider.name, status: result.status, reason: result.code }, "AI did not answer");
    if (result.code === "AI_KUOTA") pausedUntil[provider.name] = Date.now() + QUOTA_PAUSE_MS;
    codes.push(result.code);
  }
  throw aiError(bestOf(codes));
}

module.exports = { ready, chat };
