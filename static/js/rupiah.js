/* Amounts in rupiah (Target, Closing and Coach AI): a short text for reading,
   and a field where the agent types "1,5" and picks Miliar or Juta, so nobody
   has to count zeros. */
(function () {
  "use strict";

  var UNITS = [["1000000000", "Miliar"], ["1000000", "Juta"]];

  function plain(n, digits) {
    return Number(n).toLocaleString("id-ID", { maximumFractionDigits: digits == null ? 2 : digits });
  }

  // Rp30 M, Rp1,25 M, Rp850 jt, Rp500.000
  function short(n) {
    if (n == null) return "–";
    var size = Math.abs(n);
    if (size >= 999500000) return "Rp" + plain(n / 1e9) + " M";
    if (size >= 1000000) return "Rp" + plain(n / 1e6, size >= 1e8 ? 0 : 1) + " jt";
    return "Rp" + plain(n, 0);
  }

  function full(n) { return "Rp" + plain(n, 0); }

  // "1,5" or "1.5" is one and a half; "1.500" is fifteen hundred.
  function toNumber(text) {
    var t = String(text == null ? "" : text).replace(/\s+/g, "");
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "");
    t = t.replace(",", ".");
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  }

  function html(id, value, attrs) {
    var unit = value != null && value > 0 && value < 1e9 ? UNITS[1][0] : UNITS[0][0];
    var text = value == null ? "" : String(Math.round(value / unit * 1000) / 1000).replace(".", ",");
    return '<span class="rpField" data-rp="' + id + '" ' + (attrs || "") + '><input type="text" inputmode="decimal" autocomplete="off" maxlength="14" value="' + text + '" aria-label="Nilai">'
      + '<select aria-label="Satuan">' + UNITS.map(function (u) {
        return '<option value="' + u[0] + '"' + (u[0] === unit ? " selected" : "") + ">" + u[1] + "</option>";
      }).join("") + '</select></span><small class="rpHint" data-rp-hint="' + id + '">' + (value ? full(value) : "") + "</small>";
  }

  function field(id, root) { return (root || document).querySelector('[data-rp="' + id + '"]'); }

  // null: empty or not a number.
  function read(id, root) {
    var el = field(id, root);
    if (!el) return null;
    var n = toNumber(el.querySelector("input").value);
    return n == null ? null : Math.round(n * Number(el.querySelector("select").value));
  }

  function isEmpty(id, root) { return !field(id, root).querySelector("input").value.trim(); }
  function touched(id, root) { return field(id, root).getAttribute("data-touched") === "1"; }

  function onChange(e) {
    var el = e.target.closest ? e.target.closest("[data-rp]") : null;
    if (!el) return;
    el.setAttribute("data-touched", "1");
    var hint = el.parentNode.querySelector("[data-rp-hint]");
    if (!hint) return;
    var n = read(el.getAttribute("data-rp"), el.parentNode);
    hint.textContent = n == null ? (el.querySelector("input").value.trim() ? "Isi angka saja, misalnya 1,5" : "") : full(n);
  }
  document.addEventListener("input", onChange);
  document.addEventListener("change", onChange);

  window.hepiRupiah = { short: short, full: full, html: html, read: read, isEmpty: isEmpty, touched: touched };
})();
