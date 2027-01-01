"use strict";

// A stand-in for api.anthropic.com. state.replies are used one after the
// other (the last one stays); state.bodies holds everything that was sent.
const http = require("node:http");

function message(content, stop, usage) {
  return {
    id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_sequence: null,
    content: typeof content === "string" ? [{ type: "text", text: content }] : content,
    stop_reason: stop || "end_turn", usage: usage || { input_tokens: 1000, output_tokens: 200 }
  };
}
const useTool = (name, input) => message([{ type: "thinking", thinking: "", signature: "tanda" }, { type: "tool_use", id: "toolu_" + name, name, input }], "tool_use");
const failed = (status, type, text, details) => [status, { type: "error", error: Object.assign({ type, message: text }, details ? { details } : {}) }];

async function fakeClaude(t) {
  const state = { replies: [message("Halo")], bodies: [], headers: [] };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      state.bodies.push(JSON.parse(raw));
      state.headers.push(req.headers);
      const reply = state.replies.length > 1 ? state.replies.shift() : state.replies[0];
      const [status, body] = Array.isArray(reply) ? reply : [200, reply];
      res.writeHead(status, { "Content-Type": "application/json", "x-should-retry": "false" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const before = { key: process.env.ANTHROPIC_API_KEY, url: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = "kunci-claude";
  process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:" + server.address().port;
  t.after(() => {
    server.closeAllConnections();
    server.close();
    [["ANTHROPIC_API_KEY", before.key], ["ANTHROPIC_BASE_URL", before.url]].forEach(([name, value]) => {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    });
  });
  // Everything the AI was sent, as one text.
  state.sent = () => JSON.stringify(state.bodies);
  return state;
}

module.exports = { fakeClaude, message, useTool, failed };
