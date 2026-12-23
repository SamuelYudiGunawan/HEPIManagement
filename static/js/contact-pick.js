// "Ambil dari kontak": fill a name and a phone field from the phone's own
// contacts. Pages hide the button where neither way below works.
//
// - In the HEPI Android app (android/ in this repo) the app's own picker is
//   used: Android's contact list, which copes with thousands of contacts.
//   The app sends each page a hello with a code over Chrome's message
//   channel; the page opens hepi-contact://pick with that code and the app
//   answers over the same channel. In the app Chrome's picker is never
//   used, even when the channel is missing.
// - Elsewhere, Chrome on Android's Contact Picker. It loads the whole
//   address book and can crash on phones with very many contacts.
(function() {
  "use strict";

  var APP_PACKAGE = "com.hepiproperty.management";
  var IN_APP_KEY = "hepi_inApp";

  // The app's channel for this page: { port, nonce } once its hello came.
  var app = null;
  var appWaiters = [];
  var pending = null;

  function rememberInApp() {
    try { sessionStorage.setItem(IN_APP_KEY, "1"); } catch (e) {}
  }

  function knownInApp() {
    try { return sessionStorage.getItem(IN_APP_KEY) === "1"; } catch (e) { return false; }
  }

  // The first page the app opens has the app as its referrer; later pages
  // remember it for the tab.
  if (String(document.referrer || "").indexOf("android-app://" + APP_PACKAGE) === 0) rememberInApp();

  function parse(data) {
    if (typeof data !== "string") return null;
    try { return JSON.parse(data); } catch (e) { return null; }
  }

  // Chrome hands the app's channel to the page as a window message from
  // "android-app://<this site's host>/<app package>": an empty text plus
  // the channel's port. The app's hello and its answers then come on that
  // port. Web pages cannot send from an android-app:// origin; Chrome does
  // so only after checking /.well-known/assetlinks.json.
  function fromApp(origin) {
    var text = String(origin || "").replace(/\/$/, "");
    return text.indexOf("android-app://") === 0
      && (text === "android-app://" + APP_PACKAGE || text.slice(-(APP_PACKAGE.length + 1)) === "/" + APP_PACKAGE);
  }

  function onAppMessage(port, msg) {
    if (!msg) return;
    if (msg.type === "hepi-app") {
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(msg.nonce || ""))) return;
      app = { port: port, nonce: msg.nonce };
      var waiters = appWaiters;
      appWaiters = [];
      waiters.forEach(function(fn) { fn(); });
      return;
    }
    if (app && app.port === port && pending) pending(msg);
  }

  window.addEventListener("message", function(event) {
    var port = event.ports && event.ports[0];
    if (!port || !fromApp(event.origin)) return;
    rememberInApp();
    port.onmessage = function(e) { onAppMessage(port, parse(e.data)); };
    // Not what Chrome does today, but harmless: a hello in this message.
    onAppMessage(port, parse(event.data));
  });

  function chromePickerSupported() {
    return typeof navigator !== "undefined"
      && "contacts" in navigator
      && "ContactsManager" in window
      && navigator.contacts && typeof navigator.contacts.select === "function"
      && window.isSecureContext !== false;
  }

  function supported() {
    return !!app || knownInApp() || chromePickerSupported();
  }

  // In the app but this page's hello has not come yet (a tap right after
  // the page opened): wait a moment for it.
  function waitForApp(ms) {
    if (app || !knownInApp()) return Promise.resolve(!!app);
    return new Promise(function(resolve) {
      var timer = setTimeout(function() { resolve(!!app); }, ms);
      appWaiters.push(function() { clearTimeout(timer); resolve(true); });
    });
  }

  function notify(text) {
    if (typeof window.showMessage === "function") window.showMessage(text);
    else alert(text);
  }

  function pickInApp() {
    // A second tap while the list is open.
    if (pending) return Promise.resolve(null);
    return new Promise(function(resolve) {
      var id = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      var finished = false, opened = false, wentAway = false;
      var openTimer = null, backTimer = null;
      function finish(value) {
        if (finished) return;
        finished = true;
        pending = null;
        clearTimeout(openTimer);
        clearTimeout(backTimer);
        document.removeEventListener("visibilitychange", onVisibility);
        resolve(value);
      }
      function onVisibility() {
        if (document.visibilityState === "hidden") {
          wentAway = true;
          return;
        }
        // Back on the page: the answer normally arrives with it. If the
        // app was closed while the list was open, it never does.
        if (wentAway && !backTimer) {
          backTimer = setTimeout(function() {
            notify("Kontak tidak diterima. Coba lagi.");
            finish(null);
          }, 4000);
        }
      }
      pending = function(msg) {
        if (msg.id !== id) return;
        if (msg.type === "contactOpened") {
          opened = true;
          return;
        }
        if (msg.type === "contact") {
          var numbers = [];
          var phone = cleanPhone(msg.phone);
          if (phone) numbers.push(phone);
          finish({ name: cleanName([msg.name]), numbers: numbers });
          return;
        }
        if (msg.type === "contactError") notify("Daftar kontak tidak bisa dibuka.");
        finish(null);
      };
      document.addEventListener("visibilitychange", onVisibility);
      // The app did not answer at all (it was closed in the meantime).
      openTimer = setTimeout(function() {
        if (opened || wentAway) return;
        notify("Aplikasi HEPI tidak merespons. Tutup lalu buka lagi aplikasinya.");
        finish(null);
      }, 5000);
      location.href = "intent://pick?n=" + encodeURIComponent(app.nonce) + "&id=" + id
        + "#Intent;scheme=hepi-contact;package=" + APP_PACKAGE + ";end";
    });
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

  function cleanName(names) {
    return String((names || []).find(function(n) { return n && String(n).trim(); }) || "")
      .replace(/\s+/g, " ").trim().slice(0, 160);
  }

  function pickInChrome() {
    if (!chromePickerSupported()) return Promise.resolve(null);
    let request;
    try {
      request = navigator.contacts.select(["name", "tel"], { multiple: false });
    } catch (e) {
      return Promise.resolve(null);
    }
    return Promise.resolve(request).then(function(list) {
      const contact = list && list[0];
      if (!contact) return null;
      const numbers = [];
      (contact.tel || []).forEach(function(raw) {
        const phone = cleanPhone(raw);
        if (phone && numbers.indexOf(phone) < 0) numbers.push(phone);
      });
      return { name: cleanName(contact.name), numbers: numbers };
    }).catch(function() {
      return null;
    });
  }

  // Must run inside a tap: the browser refuses to open the picker otherwise.
  // Resolves to { name, phone } or null when nothing was picked.
  function pick() {
    if (!supported()) return Promise.resolve(null);
    return waitForApp(3000).then(function(inApp) {
      if (inApp) return pickInApp();
      // In the app with no channel to it: Chrome's picker is the one that
      // crashes with many contacts, so say what to do instead.
      if (knownInApp()) {
        notify("Aplikasi HEPI belum tersambung ke halaman ini. Muat ulang halaman lalu coba lagi. Kalau masih gagal, perbarui Chrome di Play Store.");
        return null;
      }
      return pickInChrome();
    }).then(function(contact) {
      if (!contact) return null;
      const numbers = contact.numbers;
      if (numbers.length <= 1) return { name: contact.name, phone: numbers[0] || "" };
      return choosePhone(numbers).then(function(phone) {
        return phone === null ? null : { name: contact.name, phone: phone };
      });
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
