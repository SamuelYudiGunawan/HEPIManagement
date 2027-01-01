"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { fakeClaude, message, useTool, failed } = require("./helpers/fakeClaude");

// The client remembers an empty balance, so each test gets a fresh one.
async function setup(t) {
  const state = await fakeClaude(t);
  ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_FALLBACK_BASE_URL", "AI_FALLBACK_MODEL", "AI_FALLBACK_API_KEY"].forEach((name) => { process.env[name] = ""; });
  ["../lib/claudeClient", "../lib/aiClient"].forEach((file) => { delete require.cache[require.resolve(file)]; });
  return { state, claude: require("../lib/claudeClient"), ai: require("../lib/aiClient") };
}
const ASK = { system: "Aturan", messages: [{ role: "user", content: "hai" }] };

test("sends what Haiku 5.5 accepts, and no temperature", async (t) => {
  const { state, ai } = await setup(t);
  assert.deepStrictEqual(await ai.chat([{ role: "system", content: "Aturan" }, { role: "user", content: "hai" }], null, { temperature: 0 }), { text: "Halo", cadangan: false });
  const body = state.bodies[0];
  assert.strictEqual(body.model, "claude-haiku-5-5");
  assert.strictEqual(body.temperature, undefined);
  assert.strictEqual(body.system[0].text, "Aturan");
  assert.deepStrictEqual(body.messages, [{ role: "user", content: "hai" }]);
  assert.strictEqual(state.headers[0].authorization, "Bearer kunci-claude");
});

test("an empty balance, in all its forms, is called that and not tried again at once", async (t) => {
  for (const reply of [
    failed(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."),
    failed(400, "invalid_request_error", "You have reached your specified API usage limits."),
    failed(402, "billing_error", "Payment required"),
    failed(429, "rate_limit_error", "Limit", { error_code: "enforced_spend_limit_reached" })
  ]) {
    const { state, claude } = await setup(t);
    state.replies = [reply];
    await assert.rejects(claude.ask(ASK), (err) => err.code === "AI_SALDO" && err.statusCode === 429 && /Saldo AI/.test(err.message));
    await assert.rejects(claude.ask(ASK), (err) => err.code === "AI_SALDO");
    assert.strictEqual(state.bodies.length, 1);
  }
});

test("busy, broken, wrong key and refusal each get their own message, without the key", async (t) => {
  for (const [reply, code] of [
    [failed(429, "rate_limit_error", "Too many requests"), "AI_RAMAI"],
    [failed(529, "overloaded_error", "Overloaded"), "AI_RAMAI"],
    [failed(500, "api_error", "Internal"), "AI_GANGGUAN"],
    [failed(401, "authentication_error", "invalid kunci-claude"), "AI_SETELAN"],
    [failed(400, "invalid_request_error", "temperature is not supported"), "AI_SETELAN"],
    [message("", "refusal"), "AI_TOLAK"],
    [message("Terpotong di", "max_tokens"), "AI_GANGGUAN"],
    [message([], "end_turn"), "AI_GANGGUAN"]
  ]) {
    const { state, claude } = await setup(t);
    state.replies = [reply];
    await assert.rejects(claude.ask(ASK), (err) => err.code === code && err.statusCode < 500 && !/kunci/.test(err.message + JSON.stringify(err)), code);
  }
});

test("a slow answer is given up on", async (t) => {
  const { claude } = await setup(t);
  const server = require("node:http").createServer(() => {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:" + server.address().port;
  await assert.rejects(claude.ask(Object.assign({ timeoutMs: 150 }, ASK)), (err) => err.code === "AI_GANGGUAN");
});

test("looks things up, gives the thinking back untouched, and adds up the cost", async (t) => {
  const { state, claude } = await setup(t);
  state.replies = [useTool("daftar", { status: "aktif" }), message("Ada 2 lead.")];
  const asked = [], used = [];
  const result = await claude.ask(Object.assign({}, ASK, {
    tools: [{ name: "daftar", description: "x", input_schema: { type: "object", properties: {}, required: [], additionalProperties: false } }],
    runTool: async (name, input) => { asked.push([name, input]); return { jumlah: 2 }; },
    onUsage: (u) => used.push(u)
  }));
  assert.strictEqual(result.text, "Ada 2 lead.");
  assert.deepStrictEqual(asked, [["daftar", { status: "aktif" }]]);
  const second = state.bodies[1].messages;
  assert.deepStrictEqual(second[1].content[0], { type: "thinking", thinking: "", signature: "tanda" });
  assert.strictEqual(second[2].content[0].content, '{"jumlah":2}');
  assert.strictEqual(state.bodies[0].tools[0].strict, true);
  // 1,000 tokens in and 200 out: 0.0001 + 0.0001 dollars.
  assert.deepStrictEqual(used, [{ masuk: 1000, keluar: 200, biaya: 200 }, { masuk: 1000, keluar: 200, biaya: 200 }]);
});

test("an AI that keeps looking things up has to answer at the last call", async (t) => {
  const { state, claude } = await setup(t);
  state.replies = [useTool("a", {}), useTool("a", {}), useTool("a", {}), message("Cukup.")];
  const tools = [{ name: "a", description: "x", input_schema: { type: "object", properties: {}, required: [], additionalProperties: false } }];
  assert.strictEqual((await claude.ask(Object.assign({}, ASK, { tools, runTool: async () => 1 }))).text, "Cukup.");
  assert.strictEqual(state.bodies.length, claude.MAX_CALLS);
  assert.deepStrictEqual(state.bodies[3].tool_choice, { type: "none" });
});

test("a lookup that breaks does not show its details to the AI", async (t) => {
  const { state, claude } = await setup(t);
  state.replies = [useTool("a", {}), message("Maaf.")];
  const tools = [{ name: "a", description: "x", input_schema: { type: "object", properties: {}, required: [], additionalProperties: false } }];
  await claude.ask(Object.assign({}, ASK, { tools, runTool: async () => { throw new Error("SELECT rahasia"); } }));
  assert.ok(!/rahasia/.test(state.sent()));
  assert.strictEqual(state.bodies[1].messages[2].content[0].is_error, true);
});

test("a spare only gets the messages it may have, or nothing", async (t) => {
  const { state, ai } = await setup(t);
  state.replies = [failed(500, "api_error", "x")];
  const got = [];
  const server = require("node:http").createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => { got.push(raw); res.end(JSON.stringify({ choices: [{ message: { content: "Cadangan" } }] })); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  Object.assign(process.env, { AI_BASE_URL: "http://127.0.0.1:" + server.address().port, AI_MODEL: "m", AI_API_KEY: "k" });
  const full = [{ role: "system", content: "S" }, { role: "user", content: "data lead" }];
  assert.deepStrictEqual(await ai.chat(full, null, {}, { spare: () => [{ role: "user", content: "umum" }] }), { text: "Cadangan", cadangan: true });
  assert.ok(!/data lead/.test(got[0]));
  await assert.rejects(ai.chat(full, null, {}, { spare: () => null }), (err) => err.code === "AI_GANGGUAN");
  assert.strictEqual(got.length, 1);
});
