// The text of "Kirim ke Grup Buyer" on Leads: what a lead is looking for, the
// way the office writes it in its WhatsApp group, closed with the agent's name
// and number (not the contact text of Pengaturan, which may carry hashtags).
// Never the buyer's name, phone number or the lead's notes.
(function () {
  "use strict";

  // 250jt, 1,5M
  function money(n) {
    var inM = n >= 1e9;
    return (n / (inM ? 1e9 : 1e6)).toLocaleString("id-ID", { maximumFractionDigits: inM ? 3 : 1 }) + (inM ? "M" : "jt");
  }

  function budget(lead) {
    var a = lead.budgetMin, b = lead.budgetMax;
    if (!a && !b) return "";
    var range = a && b && a !== b ? money(a) + " - " + money(b) : b ? money(b) : "mulai " + money(a);
    // Rentals are priced per year here, a kost per month.
    return "Budget " + range + (lead.kebutuhan === "sewa" && lead.tipe !== "Kost" ? " / tahun" : "");
  }

  // Hubungi Samuel HEPI / 081909090605
  function contact(agent) {
    var name = String(agent.nama || agent.agentCode || "").replace(/\s*\bHEPI\s*$/i, "").trim();
    var hp = digits(agent.hp);
    return (name ? "Hubungi " + name + " HEPI" : "Hubungi HEPI") + (hp ? "\n0" + hp : "");
  }

  function text(lead, agent) {
    var want = lead.kebutuhan === "beli" ? "Beli" : lead.kebutuhan === "sewa" ? "Sewa" : "";
    var furnished = { Ya: "Furnished", Semi: "Semi Furnished", Tidak: "Tidak Furnished" };
    var title = ["Cari", want, lead.tipe || (want ? "" : "Properti")].filter(Boolean).join(" ");
    var lines = [
      lead.area ? "Lokasi " + lead.area : "",
      lead.kamarTidur ? "Kamar Tidur Minimal " + lead.kamarTidur : "",
      lead.kamarMandi ? "Kamar Mandi Minimal " + lead.kamarMandi : "",
      lead.ltMin ? "Luas Tanah Minimal " + Number(lead.ltMin).toLocaleString("id-ID") + " m²" : ""
    ].concat(String(lead.kriteria || "").split("\n").map(function (line) { return line.trim(); }),
      [furnished[lead.furnished] || "", budget(lead)]).filter(Boolean);
    return [title, lines.join("\n"), contact(agent || {})].filter(Boolean).join("\n\n");
  }

  function digits(value) {
    return String(value || "").replace(/\D/g, "").replace(/^(?:62|0)/, "");
  }

  // The agent can edit the text: a warning when the buyer is in it after all.
  function leaks(value, lead) {
    var name = String(lead.nama || "").toLowerCase().replace(/\s+/g, " ").trim();
    var hp = digits(lead.hp);
    var found = [];
    if (name.length >= 3 && (" " + value.toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ").indexOf(" " + name.replace(/[^a-z0-9]+/g, " ").trim() + " ") >= 0) found.push("nama");
    if (hp.length >= 7 && value.replace(/\D/g, "").indexOf(hp) >= 0) found.push("nomor HP");
    return found.length ? "Teks ini memuat " + found.join(" dan ") + " buyer. Hapus dulu kalau tidak ingin dilihat satu grup." : "";
  }

  window.hepiBroadcast = { text: text, leaks: leaks };
})();
