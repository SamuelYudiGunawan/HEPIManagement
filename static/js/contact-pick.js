// "Ambil dari kontak": fill a name and a phone field from the phone's own
// contacts. It uses the browser's Contact Picker, which only Chrome on
// Android has; pages hide the button everywhere else.
(function() {
  "use strict";

  function supported() {
    return typeof navigator !== "undefined"
      && "contacts" in navigator
      && "ContactsManager" in window
      && navigator.contacts && typeof navigator.contacts.select === "function"
      && window.isSecureContext !== false;
  }

  // Contacts are saved every which way: "+62 812-3456-7890", "0812 3456 7890",
  // "62812...". Make them the 0812... form agents type, and keep a foreign
  // number with its +.
  function cleanPhone(raw) {
    const text = String(raw || "").trim();
    let digits = text.replace(/\D/g, "");
    if (!digits) return "";
    const plus = text.charAt(0) === "+" || text.indexOf("00") === 0;
    if (text.indexOf("00") === 0) digits = digits.replace(/^00/, "");
    if (digits.indexOf("62") === 0 && (plus || digits.length >= 11)) return "0" + digits.slice(2);
    if (plus) return "+" + digits;
    return digits;
  }

  function choosePhone(numbers) {
    return new Promise(function(resolve) {
      const overlay = document.createElement("div");
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-label", "Pilih nomor");
      overlay.style.cssText = "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:16px;";
      const box = document.createElement("div");
      box.style.cssText = "background:#fff;color:#263238;border-radius:14px;padding:16px;width:100%;max-width:340px;box-shadow:0 10px 30px rgba(0,0,0,0.25);";
      const title = document.createElement("div");
      title.textContent = "Pilih nomor";
      title.style.cssText = "font-weight:700;margin-bottom:10px;";
      box.appendChild(title);
      function done(value) {
        overlay.remove();
        resolve(value);
      }
      numbers.forEach(function(number) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = number;
        btn.style.cssText = "display:block;width:100%;margin-top:8px;padding:11px;font-size:1em;";
        btn.addEventListener("click", function() { done(number); });
        box.appendChild(btn);
      });
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Batal";
      cancel.style.cssText = "display:block;width:100%;margin-top:12px;padding:10px;background:#fff;color:#37474f;border:1px solid #b0bec5;";
      cancel.addEventListener("click", function() { done(null); });
      box.appendChild(cancel);
      overlay.addEventListener("click", function(e) { if (e.target === overlay) done(null); });
      overlay.appendChild(box);
      document.body.appendChild(overlay);
    });
  }

  // Must run inside a tap: the browser refuses to open the picker otherwise.
  // Resolves to { name, phone } or null when nothing was picked.
  function pick() {
    if (!supported()) return Promise.resolve(null);
    let request;
    try {
      request = navigator.contacts.select(["name", "tel"], { multiple: false });
    } catch (e) {
      return Promise.resolve(null);
    }
    return Promise.resolve(request).then(function(list) {
      const contact = list && list[0];
      if (!contact) return null;
      const name = String((contact.name || []).find(function(n) { return n && String(n).trim(); }) || "")
        .replace(/\s+/g, " ").trim().slice(0, 160);
      const numbers = [];
      (contact.tel || []).forEach(function(raw) {
        const phone = cleanPhone(raw);
        if (phone && numbers.indexOf(phone) < 0) numbers.push(phone);
      });
      if (numbers.length <= 1) return { name: name, phone: numbers[0] || "" };
      return choosePhone(numbers).then(function(phone) {
        return phone === null ? null : { name: name, phone: phone };
      });
    }).catch(function() {
      return null;
    });
  }

  function setValue(input, value) {
    if (!input) return;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Fill the two fields. A contact without a number still fills the name;
  // the page reads contact.phone to tell the agent it was missing.
  function fill(nameInput, phoneInput) {
    return pick().then(function(contact) {
      if (!contact) return null;
      if (contact.name) setValue(nameInput, contact.name);
      if (contact.phone) setValue(phoneInput, contact.phone);
      return contact;
    });
  }

  window.hepiContactPick = { supported: supported, pick: pick, fill: fill, cleanPhone: cleanPhone };
})();
