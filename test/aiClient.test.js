"use strict";

const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");

// A stand-in for an AI provider: answers with whatever `reply` says.
function fake() {
  const state = { hits: 0, reply: () => [200, answer("Halo")], last: null };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      state.hits++;
      state.last = { url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) };
      const [status, body, headers, delay] = state.reply();
      setTimeout(() => { res.writeHead(status, Object.assign({ "Content-Type": "application/json" }, headers)); res.end(typeof body === "string" ? body : JSON.stringify(body)); }, delay || 0);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    state.url = "http://127.0.0.1:" + server.address().port + "/v1";
    state.close = () => { server.closeAllConnections(); server.close(); };
    resolve(state);
  }));
}
function answer(text) { return { choices: [{ message: { role: "assistant", content: text } }] }; }

async function setup(t, env) {
  const main = await fake(), spare = await fake();
  t.after(() => { main.close(); spare.close(); });
  Object.assign(process.env, {
    AI_BASE_URL: main.url, AI_MODEL: "utama", AI_API_KEY: "kunci-utama", AI_EXTRA_JSON: "", AI_TIMEOUT_MS: "1000",
    AI_FALLBACK_BASE_URL: spare.url, AI_FALLBACK_MODEL: "cadangan", AI_FALLBACK_API_KEY: "kunci-cadangan", AI_FALLBACK_EXTRA_JSON: ""
  }, env);
  delete require.cache[require.resolve("../lib/aiClient")];
  return { main, spare, ai: require("../lib/aiClient") };
}
const ASK = [{ role: "user", content: "hai" }];
const QUOTA = [429, { errors: [{ code: 4006, message: "you have used up your daily free allocation of 10,000 neurons" }] }];

test("uses the main provider with its own key and model", async (t) => {
  const { main, spare, ai } = await setup(t, { AI_EXTRA_JSON: '{"reasoning_effort":"low"}' });
  assert.deepStrictEqual(await ai.chat(ASK), { text: "Halo", cadangan: false });
  assert.strictEqual(main.last.url, "/v1/chat/completions");
  assert.strictEqual(main.last.auth, "Bearer kunci-utama");
  assert.strictEqual(main.last.body.model, "utama");
  assert.strictEqual(main.last.body.reasoning_effort, "low");
  assert.strictEqual(spare.hits, 0);
});

test("quota used up: goes to the fallback, and stays there for a while", async (t) => {
  const { main, spare, ai } = await setup(t);
  main.reply = () => QUOTA;
  spare.reply = () => [200, answer("Dari cadangan")];
  assert.deepStrictEqual(await ai.chat(ASK), { text: "Dari cadangan", cadangan: true });
  assert.strictEqual(spare.last.auth, "Bearer kunci-cadangan");
  await ai.chat(ASK);
  assert.strictEqual(main.hits, 1);
  assert.strictEqual(spare.hits, 2);
});

test("busy, broken, slow or empty: the fallback answers, the main one is tried again next time", async (t) => {
  const { main, ai } = await setup(t, { AI_TIMEOUT_MS: "200" });
  for (const reply of [[429, { error: { message: "Rate limit reached, try again in 2s" } }], [503, "down"], [500, "<html>"], [200, answer("")], [200, "bukan json"], [200, answer("telat"), {}, 600]]) {
    const before = main.hits;
    main.reply = () => reply;
    assert.strictEqual((await ai.chat(ASK)).cadangan, true);
    assert.strictEqual(main.hits, before + 1);
  }
});

test("both quotas used up gives a clear message with a status the site shows", async (t) => {
  const { main, spare, ai } = await setup(t);
  main.reply = () => QUOTA;
  spare.reply = () => [402, { error: { message: "Insufficient Balance" } }];
  await assert.rejects(ai.chat(ASK), (err) => err.code === "AI_KUOTA" && err.statusCode === 429 && /Kuota AI/.test(err.message));
  await assert.rejects(ai.chat(ASK), (err) => err.code === "AI_KUOTA");
});

test("one out of quota and the other only busy counts as busy", async (t) => {
  const { main, spare, ai } = await setup(t);
  main.reply = () => QUOTA;
  spare.reply = () => [429, { error: { message: "Rate limit reached for requests per minute" } }];
  await assert.rejects(ai.chat(ASK), (err) => err.code === "AI_RAMAI" && err.statusCode === 429 && /ramai/.test(err.message));
});

test("a wrong key is reported as a setting, and never shown", async (t) => {
  const { main, spare, ai } = await setup(t);
  main.reply = spare.reply = () => [401, { error: { message: "bad key kunci-utama" } }];
  await assert.rejects(ai.chat(ASK), (err) => err.code === "AI_SETELAN" && err.statusCode < 500 && !/kunci-/.test(err.message + JSON.stringify(err)));
});

test("not set up, and without a fallback", async (t) => {
  const { main, ai } = await setup(t, { AI_FALLBACK_BASE_URL: "", AI_FALLBACK_MODEL: "", AI_FALLBACK_API_KEY: "" });
  assert.strictEqual(ai.ready(), true);
  main.reply = () => QUOTA;
  await assert.rejects(ai.chat(ASK), (err) => err.code === "AI_KUOTA");
  process.env.AI_API_KEY = "";
  assert.strictEqual(ai.ready(), false);
  await assert.rejects(ai.chat(ASK), (err) => err.code === "AI_SETELAN");
});

test("thinking text is removed from an answer", async (t) => {
  const { main, ai } = await setup(t);
  main.reply = () => [200, answer("<think>hitung dulu</think>\n\nAyo mulai.")];
  assert.strictEqual((await ai.chat(ASK)).text, "Ayo mulai.");
});
