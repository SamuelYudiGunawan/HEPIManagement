"use strict";

// A small stand-in for MySQL: it keeps rows in memory and applies the "column =
// ?" and "column >= ?" parts of a WHERE. A query that forgets agent_code
// therefore gets everybody's rows, as it would for real.
const db = require("../../lib/db");
const extraDb = require("../../lib/extraDb");
const agents = require("../../lib/agents");
const listings = require("../../lib/listings");

function setup(t, tables, agentMap) {
  const writes = [];
  const select = (sql, params) => {
    const [, columns, table, rest] = sql.match(/^SELECT ([\s\S]*?) FROM (\w+)([\s\S]*)$/) || [];
    // The listing count is a SELECT of its own inside the column list.
    const main = Array.from(sql.matchAll(/ FROM (\w+) [a-z] WHERE /g)).pop() || sql.match(/ FROM (\w+) s LEFT JOIN/) || [null, table];
    let n = 0;
    const where = (sql.split(" WHERE ").pop() || "");
    const conditions = rest && / WHERE /.test(sql) ? Array.from(where.matchAll(/(?:\w+\.)?(\w+) (=|>=) \?/g), (m) => [m[1], m[2], params[n++]]) : [];
    const rows = (tables[main[1]] || []).filter((row) => conditions.every(([c, op, v]) => (op === "=" ? String(row[c]) === String(v) : String(row[c]) >= String(v))));
    return { columns, used: n, rows };
  };
  const pool = {
    async query(sql, params) {
      params = params || [];
      if (/^INSERT/.test(sql)) {
        const [, table, columns] = sql.match(/^INSERT INTO (\w+) \(([^)]*)\)/);
        const names = columns.split(", ");
        for (let i = 0; i < params.length; i += names.length) {
          const row = Object.fromEntries(names.map((name, k) => [name, params[i + k]]));
          (tables[table] = tables[table] || []).push(row);
          writes.push([table, row]);
        }
        return [{ affectedRows: 1, insertId: 1 }];
      }
      if (/^(UPDATE|DELETE)/.test(sql)) { writes.push([sql]); return [{ affectedRows: 0 }]; }
      if (/ UNION /.test(sql)) {
        const out = [];
        sql.split(" UNION ").forEach((part) => {
          const result = select(part, params);
          params = params.slice(result.used);
          result.rows.forEach((row) => out.push({ nama: row[result.columns.trim()] }));
        });
        return [out];
      }
      const { rows } = select(sql, params);
      if (/^SELECT SUM\(jumlah\)/.test(sql)) return [[{ n: rows.reduce((sum, row) => sum + row.jumlah, 0) }]];
      const out = rows.map((row) => {
        const lead = row.lead_id == null ? null : (tables.hepi_leads || []).find((l) => l.id === row.lead_id && l.agent_code === row.agent_code);
        return Object.assign({ listing_count: 0 }, lead ? { lead_nama: lead.nama, lead_hp: lead.hp, lead_status: lead.status } : {}, row);
      });
      return [/ORDER BY id DESC/.test(sql) ? out.slice().reverse() : out];
    }
  };
  const before = [db.getPool, agents.getAgentDataFromSheet, agents.requireAgent, listings.getListings];
  db.getPool = () => pool;
  agents.getAgentDataFromSheet = async () => agentMap;
  agents.requireAgent = async (code) => {
    const agent = agentMap[String(code || "").toUpperCase().trim()];
    if (!agent) throw Object.assign(new Error("Login dulu."), { statusCode: 401 });
    return agent;
  };
  listings.getListings = async () => [];
  extraDb.setAvailableForTests(true);
  t.after(() => {
    [db.getPool, agents.getAgentDataFromSheet, agents.requireAgent, listings.getListings] = before;
    extraDb.setAvailableForTests(false);
  });
  return { tables, writes };
}

module.exports = { setup };
