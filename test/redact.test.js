"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { redact } = require("../lib/redact");

const NAMES = ["Budi Santoso", "Bu Ani", "Buyer Ruko Pandanaran", "Dewi"];

test("phone numbers in any writing are taken out", () => {
  ["081234567890", "0812-3456-7890", "+62 812 3456 7890", "62812 3456 7890", "8123456789", "024-7654321", "wa.me/6281234567890"].forEach((hp) => {
    const out = redact("hubungi " + hp + " ya", []);
    assert.ok(!/\d{4}/.test(out), hp + " -> " + out);
    assert.match(out, /\[nomor\]/);
  });
});

test("amounts, dates and counts stay", () => {
  ["Rp1.500.000.000", "1500000000", "850 juta", "850000000", "1,5 M", "2027-01-15", "15/01/2027", "30 lead, 4 survei", "LT 120 LB 90", "800.000.000-900.000.000", "08.00 sampai 10.00"]
    .forEach((text) => assert.strictEqual(redact(text, []), text));
});

test("email addresses and ID numbers are taken out", () => {
  assert.strictEqual(redact("kirim ke budi.s@mail.co.id", []), "kirim ke [email]");
  assert.strictEqual(redact("KTP 3374012345678901", []), "KTP [nomor]");
});

test("names of the agent's own clients are taken out, whole or in part", () => {
  assert.strictEqual(redact("budi santoso mau survei", NAMES), "[klien] mau survei");
  assert.strictEqual(redact("Santoso masih ragu", NAMES), "[klien] masih ragu");
  assert.strictEqual(redact("DEWI minta diskon", NAMES), "[klien] minta diskon");
  assert.strictEqual(redact("ani setuju", NAMES), "[klien] setuju");
});

test("ordinary words in a lead's name are left alone", () => {
  assert.strictEqual(redact("buyer cari ruko di pandanaran", NAMES), "buyer cari ruko di [klien]");
  assert.strictEqual(redact("hari ini jadi survei", ["Hari", "Adi"]), "hari ini jadi survei");
});

test("a name after Pak, Bu, Mas and so on goes too, recorded or not", () => {
  assert.strictEqual(redact("Pak Joko Widodo nawar terus", []), "Pak [klien] nawar terus");
  assert.strictEqual(redact("bu sinta belum bales", []), "bu [klien] belum bales");
  assert.strictEqual(redact("ibu mau lihat lagi", []), "ibu mau lihat lagi");
  assert.strictEqual(redact("bapak yang kemarin", []), "bapak yang kemarin");
});

test("odd input is safe", () => {
  assert.strictEqual(redact(null, NAMES), "");
  assert.strictEqual(redact("a.b*c", ["(", "a.b*c ("]), "a.b*c");
});
