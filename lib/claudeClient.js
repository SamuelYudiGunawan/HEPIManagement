"use strict";

// Talks to Claude Haiku 5.5 through Anthropic's own library. The key is only
// read from ANTHROPIC_API_KEY on the server: it is never logged, and never
// part of an error or an answer.
//
// Names, phone numbers and email addresses are taken out before anything gets
// here (lib/redact.js). The AI can only read, through the tools a feature
// hands it; nothing here writes.

const { aiError } = require("./aiErrors");

const MODEL = "claude-haiku-5-5";
// Dollars per million tokens, for prompts up to 100,000 tokens (platform.
// claude.com/docs/en/about-claude/pricing, checked 2027-01-01). The prompts
// here are far below that.
const PRICE = { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 };
// Thinking counts too, so this is well above the length of an answer.
const MAX_TOKENS = 8000;
const TIMEOUT_MS = 25000;
// Calls for one question when the AI may look things up. The last one has to
// answer with what it has.
const MAX_CALLS = 4;
// An empty balance is not asked again for this long (somebody may top up).
const BALANCE_PAUSE_MS = 5 * 60 * 1000;

let pausedUntil = 0;

function key() {
  return String(process.env.ANTHROPIC_API_KEY || "").trim();
}

function ready() {
  return !!key();
}

// Loaded at the first question: the library is large, and the site also runs
// without an AI.
function library() {
  return require("@anthropic-ai/sdk");
}

// Why Claude did not answer. An empty balance and the office's own spending
// limit arrive as a 400 whose text is the only thing that tells them apart
// from a wrong request; the account's monthly limit is a 429 with a code.
function failure(err) {
  const sdk = library();
  if (err instanceof sdk.APIConnectionError || err instanceof sdk.APIUserAbortError) return "AI_GANGGUAN";
  const status = err && err.status;
  const text = String((err && err.message) || "");
  if (status === 402) return "AI_SALDO";
  if (status === 400) return /credit balance is too low|specified API usage limits/i.test(text) ? "AI_SALDO" : "AI_SETELAN";
  if (status === 429) return /enforced_spend_limit_reached/.test(text + JSON.stringify(err.error || "")) ? "AI_SALDO" : "AI_RAMAI";
  if (status === 529) return "AI_RAMAI";
  if (status === 401 || status === 403 || status === 404 || status === 422) return "AI_SETELAN";
  return "AI_GANGGUAN";
}

// Millionths of a dollar for one answer.
function costOf(usage) {
  const n = (value) => Number(value) || 0;
  return Math.round(n(usage.input_tokens) * PRICE.input + n(usage.output_tokens) * PRICE.output
    + n(usage.cache_creation_input_tokens) * PRICE.cacheWrite + n(usage.cache_read_input_tokens) * PRICE.cacheRead);
}

async function runTools(calls, runTool) {
  return Promise.all(calls.map(async (call) => {
    try {
      return { type: "tool_result", tool_use_id: call.id, content: JSON.stringify(await runTool(call.name, call.input || {})) };
    } catch (err) {
      // Only our own short messages ("Lead tidak ditemukan."), never details.
      const text = err && err.statusCode && err.statusCode < 500 ? err.message : "Data tidak bisa dibaca.";
      return { type: "tool_result", tool_use_id: call.id, content: text, is_error: true };
    }
  }));
}

// options:
//   system, messages    the question; system may be a list, with the part that
//                       never changes first
//   schema              answer with JSON of this shape (then `data` is set)
//   tools, runTool      what the AI may look up, and the function that does it
//   effort              "low" or "medium": how long it thinks
//   timeoutMs           for the whole question, lookups included
//   onUsage(usage)      tokens and cost, also of a question that failed later
// Gives { text, data }, or throws one of aiErrors.
async function ask(options, log) {
  if (!ready()) throw aiError("AI_SETELAN");
  if (pausedUntil > Date.now()) throw aiError("AI_SALDO");
  const signal = AbortSignal.timeout(options.timeoutMs || TIMEOUT_MS);
  const messages = options.messages.slice();
  const client = new (library().default)({ apiKey: key(), maxRetries: 1 });
  const request = {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    thinking: { type: "adaptive" },
    output_config: { effort: options.effort || "low" },
    // The instructions are the same for the next question and the next lookup.
    system: [].concat(options.system).map((text) => ({ type: "text", text, cache_control: { type: "ephemeral" } }))
  };
  if (options.schema) request.output_config.format = { type: "json_schema", schema: options.schema };
  if (options.tools) request.tools = options.tools.map((tool) => Object.assign({ strict: true }, tool));

  for (let call = 1; ; call++) {
    if (options.tools && call === MAX_CALLS) request.tool_choice = { type: "none" };
    let answer;
    try {
      answer = await client.messages.create(Object.assign({}, request, { messages }), { signal });
    } catch (err) {
      const code = failure(err);
      if (code === "AI_SALDO") pausedUntil = Date.now() + BALANCE_PAUSE_MS;
      if (log) log.warn({ provider: "claude", status: (err && err.status) || 0, reason: code }, "AI did not answer");
      throw aiError(code);
    }
    if (options.onUsage) {
      const u = answer.usage || {};
      options.onUsage({
        masuk: (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0),
        keluar: Number(u.output_tokens) || 0,
        biaya: costOf(u)
      });
    }
    if (answer.stop_reason === "refusal") throw aiError("AI_TOLAK");
    if (answer.stop_reason === "tool_use" && options.runTool && call < MAX_CALLS) {
      const results = await runTools(answer.content.filter((block) => block.type === "tool_use"), options.runTool);
      // The thinking in the answer has to go back exactly as it came.
      messages.push({ role: "assistant", content: answer.content }, { role: "user", content: results });
      continue;
    }
    const text = answer.content.filter((block) => block.type === "text").map((block) => block.text).join("").trim();
    // Anything but a finished answer (cut off, not in the asked shape) is not used.
    if (answer.stop_reason !== "end_turn" || !text) {
      if (log) log.warn({ provider: "claude", stop: answer.stop_reason }, "AI answer was not usable");
      throw aiError("AI_GANGGUAN");
    }
    if (!options.schema) return { text, data: null };
    try {
      return { text, data: JSON.parse(text) };
    } catch (err) {
      throw aiError("AI_GANGGUAN");
    }
  }
}

module.exports = { ready, ask, costOf, MAX_CALLS };
