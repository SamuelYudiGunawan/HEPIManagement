"use strict";

// Coach AI (FEATURE_COACH): a coach each agent can talk to about their own
// Target. It starts with six questions. Those are asked by the app itself,
// one at a time, so they cost no AI quota and still work when the AI is out;
// the first three fill in the empty targets with a formula, and only after the
// agent presses Pakai.
//
// What goes to the AI: the agent's target numbers, the answers, and the last
// messages, all without client names, phone numbers or email addresses
// (lib/redact.js). The cleaned text is also what is kept and shown. With
// FEATURE_TANYA_LEADS Claude can also look up the agent's own leads
// (lib/leadsAi.js); messages about those never go to a spare provider. Only
// the agent can read a chat; HPSAM and HPELS see counts.

const ai = require("./aiClient");
const claude = require("./claudeClient");
const usage = require("./aiUsage");
const leadsAi = require("./leadsAi");
const agents = require("./agents");
const access = require("./access");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const goals = require("./goals");
const math = require("./goalMath");
const { redact } = require("./redact");

const MESSAGES = extraDb.TABLES.coachMessages.table;
const MAX_TEXT = 1000;
const KEEP = 200;
const CONTEXT = 10;
// Looking leads up takes a few calls in a row.
const LEADS_WAIT_MS = 45000;

const WORDS = { satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10 };

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

// ---- reading and shaping text ----

function digits(text) {
  return String(text == null ? "" : text).toLowerCase().replace(/\p{L}+/gu, (word) => WORDS[word] || word);
}

// "sekitar 8", "8-10" (the middle). null when there is no number.
function readCount(text) {
  const t = digits(text);
  const range = t.match(/(\d+)\s*(?:-|–|sampai|sd|s\/d)\s*(\d+)/);
  if (range) return Math.round((Number(range[1]) + Number(range[2])) / 2);
  const one = t.match(/\d+/);
  return one ? Number(one[0]) : null;
}

// "3 dari 10", "dari 10 lead paling 4", "30%".
function readOfTen(text) {
  const t = digits(text);
  const percent = t.match(/(\d+)\s*(?:%|persen)/);
  if (percent) return Math.round(Number(percent[1]) / 10);
  const rest = t.replace(/dari\s*10(?!\d)|(?<!\d)10\s*leads?/g, " ");
  const n = readCount(rest);
  return n == null ? readCount(t) : n;
}

// "7 hari, 8-12 jam": 7. null when the days are not said as a number.
function workDays(text) {
  const all = Array.from(digits(text).matchAll(/(\d+)\s*hari/g), (m) => Number(m[1])).filter((n) => n >= 1 && n <= 7);
  return all.length ? Math.max(...all) : null;
}

// Every answer ends with one thing to do. When the model forgot, one that
// fits the numbers is added.
function withAction(text, fallback) {
  const at = text.search(/(?:^|\n)[\s*_#>-]*tindakan[\s*_]*:/i);
  const body = (at < 0 ? text : text.slice(0, at)).trim();
  const action = at < 0 ? "" : text.slice(at).replace(/^[\s\S]*?tindakan[\s*_]*:[\s*_]*/i, "").trim();
  return (body ? body + "\n\n" : "") + "Tindakan: " + (action || fallback);
}

// Some models only take turns that alternate and start with the user.
function toTurns(messages) {
  const turns = [];
  messages.forEach((m) => {
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.content += "\n\n" + m.isi;
    else if (last || m.role === "user") turns.push({ role: m.role, content: m.isi });
  });
  return turns;
}

function rupiah(n) {
  const text = (value, digitsMax) => value.toLocaleString("id-ID", { maximumFractionDigits: digitsMax });
  return n >= 999500000 ? "Rp" + text(n / 1e9, 2) + " miliar" : "Rp" + text(n / 1e6, 1) + " juta";
}

// ---- the questions ----

const QUESTIONS = [
  {
    key: "rataNilai",
    tanya: "Rata-rata nilai per closing kamu berapa, dan biasanya tipe serta area apa? Contoh: 1,2 M, rumah di Banyumanik.",
    read: (text) => math.parseRupiah(text), min: 1000000, max: 1000000000000,
    salah: "Tulis nilainya juga, misalnya 850 juta atau 1,2 M.", show: rupiah
  },
  {
    key: "surveiPerClosing",
    tanya: "Biasanya berapa kali survei sampai dapat 1 closing?",
    read: readCount, min: 1, max: 200, salah: "Tulis angkanya, antara 1 dan 200.", show: (n) => n + " survei per closing"
  },
  {
    key: "surveiPer10Lead",
    tanya: "Dari 10 lead yang masuk, berapa yang jadi survei?",
    read: readOfTen, min: 1, max: 10, salah: "Tulis angka 1 sampai 10.", show: (n) => n + " dari 10 lead jadi survei"
  },
  { key: "waktu", tanya: "Seminggu kamu kerja berapa hari, dan kira-kira berapa jam sehari?" },
  { key: "sumber", tanya: "Lead kamu paling banyak datang dari mana?" },
  { key: "gagal", tanya: "Apa yang paling sering bikin closing kamu gagal?" }
];
const LABELS = { rataNilai: "Tipe dan area", waktu: "Waktu kerja", sumber: "Sumber lead terbanyak", gagal: "Penyebab gagal closing" };
const OPENING = "Halo! Target setahunmu sudah terkunci, sekarang kita susun cara mencapainya. Ada 6 pertanyaan singkat. Kalau belum tahu jawabannya, tidak apa-apa.";

function interviewOf(profil) {
  const w = profil && profil.wawancara;
  return w && typeof w === "object" ? w : null;
}

// ---- storage ----

async function requireUser(agentCode) {
  const agent = await goals.requireUser(agentCode);
  if (access.featuresFor(agent).coach !== true) throw httpError(403, "Coach AI tidak tersedia untuk akun kamu.");
  return agent;
}

// Everybody this agent has on record. If this cannot be read, nothing is sent.
async function clientNames(kode) {
  const t = extraDb.TABLES;
  const [rows] = await extraDb.getPool().query(
    "SELECT nama FROM " + t.leads.table + " WHERE agent_code = ? UNION SELECT klien_nama FROM " + t.surveys.table + " WHERE agent_code = ?"
      + " UNION SELECT nama FROM hepi_buyer_needs WHERE agent_code = ? UNION SELECT owner_name FROM " + t.owners.table + " WHERE updated_by = ?",
    [kode, kode, kode, kode]
  );
  return rows.map((row) => String(row.nama || "")).filter(Boolean);
}

async function readMessages(kode, limit) {
  const [rows] = await extraDb.getPool().query(
    "SELECT role, isi, created_at, dari_leads FROM " + MESSAGES + " WHERE agent_code = ? ORDER BY id DESC LIMIT " + Number(limit), [kode]
  );
  return rows.reverse().map((row) => ({ role: String(row.role), isi: String(row.isi), at: db.fromDbDateTime(row.created_at), leads: Number(row.dari_leads) === 1 }));
}

// about: these messages say something about the agent's leads.
async function addMessages(kode, list, about) {
  const now = db.nowDb(), pool = extraDb.getPool();
  await pool.query("INSERT INTO " + MESSAGES + " (agent_code, role, isi, created_at, dari_leads) VALUES " + list.map(() => "(?, ?, ?, ?, ?)").join(", "),
    [].concat(...list.map(([role, isi]) => [kode, role, isi, now, about ? 1 : 0])));
  const [old] = await pool.query("SELECT id FROM " + MESSAGES + " WHERE agent_code = ? ORDER BY id DESC LIMIT 1 OFFSET " + KEEP, [kode]);
  if (old.length) await pool.query("DELETE FROM " + MESSAGES + " WHERE agent_code = ? AND id <= ?", [kode, old[0].id]);
}

// For the page: lead numbers become names again, on the agent's screen only.
async function forScreen(agentCode, messages) {
  const own = messages.some((m) => /\[lead \d+\]/i.test(m.isi)) ? await leadsAi.ownLeads(agentCode).catch(() => []) : [];
  return messages.map((m) => ({ role: m.role, isi: leadsAi.show(m.isi, own), at: m.at }));
}

// ---- what the AI is told ----

function metricText(name, item, active) {
  const show = name === "nilai" ? rupiah : (n) => String(Math.ceil(n));
  const label = goals.LABELS[name];
  if (name === "nilai" && !active) return label + ": target " + rupiah(item.target) + ", realisasi belum dicatat";
  if (item.target == null) return label + ": " + show(item.realisasi) + ", target belum diatur";
  return label + ": " + show(item.realisasi) + " dari " + show(item.target) + " (" + item.persen + "%)"
    + (item.sisa > 0 ? ", sisa " + show(item.sisa) : ", tercapai");
}

// What this month still asks of one week, in whole numbers. Worked out here
// because a small model gets sums like these wrong, or makes up its own.
function weekLines(view) {
  const w = interviewOf(view.profil);
  const days = workDays(w && w.teks && w.teks.waktu);
  return math.COUNTS.map((name) => {
    const item = view.bulan && view.bulan.items[name];
    const label = "- " + goals.LABELS[name] + ": ";
    if (!item || item.target == null) return label + "target belum diatur";
    if (!(item.sisa > 0)) return label + "target bulan ini sudah tercapai";
    if (item.perMinggu < 1) {
      const every = Math.floor(1 / item.perMinggu);
      return label + (every > 1 ? "1 tiap " + every + " minggu" : "1 minggu ini");
    }
    const week = Math.ceil(item.perMinggu);
    return label + week + " minggu ini" + (days && week > days ? ", sekitar " + Math.ceil(week / days) + " per hari kerja" : "");
  });
}

function briefing(view) {
  const lines = ["Hari ini " + dates.longDay(view.today) + "."];
  [["Bulan ini", view.bulan], ["Kuartal ini", view.kuartal], ["Setahun", view.setahun]].forEach(([title, period]) => {
    if (!period) return;
    lines.push("", title + " (" + period.label + "):");
    goals.METRICS.forEach((name) => lines.push("- " + metricText(name, period.items[name], view.nilaiAktif)));
  });
  lines.push("", "KEBUTUHAN MINGGU INI (sudah dihitung dari sisa target bulan ini):", ...weekLines(view));
  const w = interviewOf(view.profil), angka = view.profil.hitung || (w && w.angka);
  if (angka) {
    lines.push("", "Angka kerja agen:");
    QUESTIONS.filter((q) => q.show && angka[q.key]).forEach((q) => lines.push("- " + (q.key === "rataNilai" ? "Rata-rata nilai per closing " : "")
      + q.show(angka[q.key]) + (w && w.perkiraan && w.perkiraan.indexOf(q.key) >= 0 ? " (masih perkiraan)" : "")));
  }
  if (w && w.teks) {
    lines.push("", "Jawaban wawancara:");
    Object.keys(LABELS).forEach((key) => { if (w.teks[key]) lines.push("- " + LABELS[key] + ": " + w.teks[key]); });
  }
  return lines.join("\n");
}

// withLeads: the AI can look up the agent's leads (only Claude can).
function systemPrompt(view, withLeads) {
  return [
    "Kamu coach untuk agen properti di Semarang. Kamu agen properti papan atas yang masih turun ke lapangan, motivator, dan praktisi NLP.",
    "Kamu membantu agen mencapai target yang sudah dia kunci sendiri untuk tahun ini.",
    "",
    "Berpikirlah seperti konsultan: baca dulu situasinya dari angka dan cerita agen, temukan satu penyebab yang paling menentukan, lalu beri satu saran utama beserta alasannya. Sebut dari angka atau cerita mana kamu menyimpulkannya. Kalau informasinya kurang untuk memberi saran yang tepat, ajukan satu pertanyaan yang paling penting. Jangan memberi daftar tips umum dan jangan sekadar mengulang angka.",
    "",
    "Cara menjawab:",
    "- Bahasa Indonesia sehari-hari yang santai dan hangat, pakai \"kamu\", seperti senior ngobrol dengan rekan satu tim. Kalimat pendek. Langsung ke inti, paling banyak 150 kata.",
    "- Kalau membahas rencana atau target, sebut angka dari KEBUTUHAN MINGGU INI apa adanya. Jumlah di setiap langkah harus berasal dari angka itu atau dari angka kerja agen, dan jelas hubungannya. Jangan memakai jumlah lain.",
    "- Lead, survei, dan closing di DATA AGEN adalah jumlah, bukan daftar orang." + (withLeads ? "" : " Kamu tidak tahu siapa lead-nya atau mana yang serius; jelaskan cara agen memilihnya sendiri."),
  ].concat(withLeads ? leadsAi.RULES : [], [
    "- Jangan mengarang angka, harga pasar, suku bunga, atau aturan. Kalau tidak tahu, bilang tidak tahu.",
    "- Jangan menyarankan bonus, diskon, hadiah, cashback, promo, atau janji lain ke klien, kecuali agen sendiri bilang itu memang ada. Yang bisa ditawarkan agen: info yang jelas, jadwal survei, pilihan listing lain, dan bantuan menyampaikan tawaran ke pemilik.",
    "- Aplikasi HEPI tidak mengirim pesan ke klien. Semua chat, telepon, dan pengingat ke klien dilakukan agen sendiri. Jangan menyebut fitur otomatis.",
    "- Kalau target terasa berat, bahas cara mencapainya dan pecah jadi langkah kecil. Jangan menyarankan menurunkan total setahun.",
    "- Pakai teknik NLP di dalam kalimat untuk klien, misalnya pertanyaan terbuka, menyamakan bahasa, mengubah sudut pandang, atau dua pilihan jadwal. Jangan menyuruh agen membayangkan atau merasakan sesuatu, kecuali dia minta dimotivasi. Jangan mengajarkan cara menipu, menekan, atau menyembunyikan cacat properti dari klien.",
    "- Kalau diminta contoh chat atau dialog, tulis kalimat yang siap dipakai.",
    "- Jangan meminta nama, nomor HP, atau data pribadi klien. Tulisan [klien], [nomor], dan [email] berarti datanya disamarkan; cukup sebut \"klien\".",
    "- Untuk pajak, hukum, dan sertifikat, sarankan memastikan ke notaris/PPAT.",
    "- Di luar pekerjaan properti, target, dan semangat kerja, arahkan kembali dengan sopan.",
    "- Tulis teks biasa. Boleh daftar pendek dengan tanda \"-\". Tanpa tabel, judul, atau emoji.",
    "- Selalu tutup dengan tepat satu baris: \"Tindakan: \" lalu satu hal konkret yang bisa dikerjakan hari ini atau besok, lengkap dengan jumlahnya.",
    "",
    "Contoh gaya bahasa (tiru gayanya saja, jangan salin isi atau angkanya):",
    "Agen: Klien habis survei kok diam ya?",
    "Kamu: Wajar, diam belum tentu menolak. Biasanya ada yang masih mengganjal tapi belum dia sampaikan. Jangan langsung tanya \"jadi ambil?\". Coba kirim ini:",
    "\"Dari rumah yang kemarin, bagian mana yang paling cocok, dan mana yang masih bikin ragu?\"",
    "Begitu dia jawab, kamu tahu apa yang perlu dibereskan dulu.",
    "Tindakan: Kirim pertanyaan itu ke 2 klien yang belum memberi kabar setelah survei, hari ini.",
    "",
    "DATA AGEN",
    briefing(view)
  ]).join("\n");
}

const ANALYSIS = "Susun strategi saya dari target dan jawaban wawancara. Urutannya: (1) satu kalimat berisi jumlah lead dan survei yang saya butuhkan minggu ini, (2) satu kekuatan saya, (3) satu hambatan terbesar, (4) rencana minggu pertama, paling banyak 3 langkah, yang memakai jumlah tadi serta sumber lead dan waktu kerja saya. Salah satu langkah harus mengatasi penyebab gagal closing saya dan berisi satu contoh kalimat untuk klien. Kalau targetnya belum diatur, bilang begitu dan jangan mengarang jumlah.";

// For an answer that forgot its action: what is furthest behind this month.
function fallbackAction(view) {
  const actions = {
    closing: "Hubungi 3 klien yang sudah survei hari ini dan tanyakan apa yang masih mengganjal.",
    survey: "Hubungi 5 lead hari ini dan tawarkan dua pilihan jadwal survei.",
    lead: "Posting 1 listing terbaikmu hari ini dan catat setiap lead yang masuk.",
    listing: "Hubungi 3 pemilik properti hari ini dan tawarkan bantuan memasarkan."
  };
  const items = (view.bulan && view.bulan.items) || {};
  const open = Object.keys(actions).filter((key) => items[key] && items[key].target != null && items[key].sisa > 0)
    .sort((a, b) => items[a].persen - items[b].persen);
  return actions[open[0] || "survey"];
}

// ---- the page ----

async function proposalOf(agentCode, view) {
  const w = interviewOf(view.profil);
  if (!w || !w.selesai || w.dipakai) return null;
  const result = await goals.calculate(agentCode, Object.assign({ tahun: view.tahun }, w.angka));
  return Object.assign({ perkiraan: (w.perkiraan || []).length > 0 }, result.usulan);
}

async function page(agentCode) {
  const agent = await requireUser(agentCode);
  const view = await goals.overview(agentCode);
  const w = view && interviewOf(view.profil);
  const active = w && !w.selesai ? w : null;
  const [pesan, usulan, pemakaian] = await Promise.all([
    readMessages(agent.kode, KEEP).then((list) => forScreen(agentCode, list)),
    view ? proposalOf(agentCode, view) : null,
    agents.isSuper(agent) ? usage.report() : null
  ]);
  return {
    siap: ai.ready(),
    tanyaLeads: leadsAi.canUse(agent),
    adaTarget: !!view,
    pesan,
    wawancara: active ? { langkah: active.langkah + 1, total: QUESTIONS.length } : null,
    sudahWawancara: !!(w && w.selesai),
    usulan,
    pemakaian
  };
}

async function requireView(agentCode) {
  const view = await goals.overview(agentCode);
  if (!view) throw httpError(409, "Isi dan kunci target tahun ini dulu di menu Target.");
  return view;
}

function readText(value) {
  const text = String(value == null ? "" : value).replace(/\r\n/g, "\n").trim();
  if (!text) throw httpError(400, "Tulis pesan dulu.");
  if (text.length > MAX_TEXT) throw httpError(400, "Pesan maksimal " + MAX_TEXT.toLocaleString("id-ID") + " karakter.");
  return text;
}

// body: { mulai: true }, { jawab: "..." } or { belumTahu: true }, with
// `langkah` (the question being answered) so a double tap answers only once.
async function interview(agentCode, body) {
  const agent = await requireUser(agentCode);
  const view = await requireView(agentCode);
  body = body || {};
  const save = (w) => goals.updateProfile(agentCode, view.tahun, (profil) => Object.assign(profil, { wawancara: w }));
  if (body.mulai === true) {
    const w = interviewOf(view.profil);
    if (!w || w.selesai) {
      await save({ langkah: 0, angka: {}, teks: {}, perkiraan: [], selesai: false });
      await addMessages(agent.kode, [["assistant", OPENING + "\n\n" + QUESTIONS[0].tanya]]);
    }
    return page(agentCode);
  }

  const [names, suggested] = await Promise.all([clientNames(agent.kode), goals.suggest(agent)]);
  let said = [];
  await goals.updateProfile(agentCode, view.tahun, (profil) => {
    // Runs again when the database asks for a retry.
    said = [];
    const w = interviewOf(profil);
    if (!w || w.selesai) throw httpError(409, "Wawancara sudah selesai. Muat ulang halaman.");
    if (Number(body.langkah) !== w.langkah + 1) throw httpError(409, "Pertanyaan ini sudah dijawab. Muat ulang halaman.");
    const q = QUESTIONS[w.langkah];
    const next = Object.assign({}, w, { angka: Object.assign({}, w.angka), teks: Object.assign({}, w.teks), perkiraan: (w.perkiraan || []).slice() });
    let note = "";
    if (body.belumTahu === true) {
      said.push(["user", "Belum tahu"]);
      if (q.show) {
        const guess = suggested[q.key];
        next.angka[q.key] = guess.nilai;
        next.perkiraan.push(q.key);
        note = "Tidak apa-apa. Kita pakai perkiraan dulu: " + q.show(guess.nilai) + " (dari " + guess.dari + ").\n\n";
      } else {
        next.teks[q.key] = "belum tahu";
      }
    } else {
      const raw = readText(body.jawab);
      const clean = redact(raw, names);
      if (q.show) {
        const n = q.read(raw);
        if (n == null || n < q.min || n > q.max) throw httpError(400, q.salah);
        next.angka[q.key] = n;
        note = "Oke, " + q.show(n) + ".\n\n";
      }
      if (LABELS[q.key]) next.teks[q.key] = clean.slice(0, 300);
      said.push(["user", clean]);
    }
    next.langkah += 1;
    if (next.langkah < QUESTIONS.length) {
      said.push(["assistant", note + QUESTIONS[next.langkah].tanya]);
    } else {
      next.selesai = true;
      const before = profil.hitung && profil.hitung.listingPerBulan;
      next.angka.listingPerBulan = before != null ? before : suggested.listingPerBulan.nilai;
      said.push(["assistant", "Sip, lengkap. Di bawah ini usulan targetnya. Target baru berubah setelah kamu tekan Pakai."]);
    }
    return Object.assign(profil, { wawancara: next });
  });
  await addMessages(agent.kode, said);
  return page(agentCode);
}

// The agent agrees with the proposed targets.
async function accept(agentCode) {
  const agent = await requireUser(agentCode);
  const view = await requireView(agentCode);
  const w = interviewOf(view.profil);
  if (!w || !w.selesai) throw httpError(409, "Selesaikan wawancara dulu.");
  if (!w.dipakai) {
    await goals.calculate(agentCode, Object.assign({ tahun: view.tahun, simpan: true }, w.angka), { wawancara: Object.assign({}, w, { dipakai: true }) });
    await addMessages(agent.kode, [["assistant", "Target closing, survei, lead, dan listing sudah terisi. Kamu bisa mengubahnya kapan saja di menu Target."]]);
  }
  return page(agentCode);
}

// One question at a time for each agent: a second tap waits for the first.
const busy = new Set();

// body: { teks } or { analisis: true }: advice from the numbers and answers alone
// (right after the questions, or from its own button). With leads also `lead`
// (numbers picked from an earlier list) and tanpaLead: true (no lead is meant).
// Gives { pesan }, or { pilih } when it is not clear which lead is meant; then
// nothing was sent to the AI.
async function send(agentCode, body, log) {
  const agent = await requireUser(agentCode);
  body = body || {};
  const first = body.analisis === true;
  const raw = first ? "" : readText(body.teks);
  if (busy.has(agent.kode)) throw httpError(409, "Tunggu jawaban sebelumnya dulu.");
  busy.add(agent.kode);
  try {
    const view = await requireView(agentCode);
    const withLeads = !first && leadsAi.canUse(agent);
    const [allNames, history, own] = await Promise.all([
      clientNames(agent.kode), first ? [] : readMessages(agent.kode, CONTEXT), withLeads ? leadsAi.ownLeads(agentCode) : []
    ]);
    const names = leadsAi.namesOnly(allNames, own);
    let text = ANALYSIS, about = false;
    if (!first) {
      const found = withLeads && body.tanpaLead !== true ? leadsAi.resolve(raw, own, body.lead) : { text: raw, ids: [] };
      if (found.pilih) return { pilih: found.pilih };
      text = redact(found.text, names);
      about = /\[lead \d+\]/i.test(text);
    }
    // A strategy starts from the numbers alone, so it does not repeat what an
    // older one got wrong. Cleaned again: a client may have been added after an old message.
    const ask = (messages, leads) => [{ role: "system", content: systemPrompt(view, leads) }]
      .concat(toTurns(messages.map((m) => ({ role: m.role, isi: redact(m.isi, names) })).concat([{ role: "user", isi: text }])));
    const plain = history.filter((m) => !m.leads);
    const result = await usage.run(agent.kode, about ? "leads" : "coach", log, async (meter) => {
      const look = withLeads ? leadsAi.toolbox(agentCode, names, () => { about = true; meter.fitur = "leads"; }) : {};
      return ai.chat(ask(claude.ready() ? history : plain, withLeads), log, null, {
        effort: "medium", tools: look.tools, runTool: look.runTool, timeoutMs: withLeads ? LEADS_WAIT_MS : undefined,
        onUsage: meter.onUsage, onFailure: meter.onFailure,
        spare: () => (about ? null : ask(plain, false))
      });
    });
    // An answer to an older message about a lead is about that lead as well.
    if (!result.cadangan && claude.ready() && history.some((m) => m.leads)) about = true;
    const answer = withAction(result.text, fallbackAction(view)).slice(0, 8000);
    await addMessages(agent.kode, (first ? [] : [["user", text]]).concat([["assistant", answer]]), about);
    return { pesan: await forScreen(agentCode, await readMessages(agent.kode, first ? 1 : 2)) };
  } finally {
    busy.delete(agent.kode);
  }
}

// Clears the chat. The targets and the answers behind them stay.
async function clear(agentCode) {
  const agent = await requireUser(agentCode);
  await extraDb.getPool().query("DELETE FROM " + MESSAGES + " WHERE agent_code = ?", [agent.kode]);
  return page(agentCode);
}

module.exports = { page, interview, accept, send, clear, readCount, readOfTen, workDays, withAction, toTurns, systemPrompt, digits, clientNames };
