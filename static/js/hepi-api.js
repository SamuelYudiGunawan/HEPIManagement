function hepiApi(path, options) {
  options = options || {};
  var method = String(options.method || (options.body || options.formData ? "POST" : "GET")).toUpperCase();
  var timeoutMs = Number(options.timeoutMs || (options.formData ? 180000 : 45000));
  var retryCount = options.retry == null ? (method === "GET" ? 1 : 0) : Number(options.retry) || 0;

  function request(attempt) {
    var init = {
      method: method,
      credentials: "same-origin",
      // "no-cache" lets a GET reuse the browser's copy after a 304.
      cache: options.cache || "no-store",
      headers: { "Accept": "application/json" }
    };
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller ? setTimeout(function() { controller.abort(); }, timeoutMs) : null;
    if (controller) init.signal = controller.signal;

    if (options.formData) {
      init.body = options.formData;
    } else if (options.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    }

    return fetch(path, init).then(function(res) {
      return res.text().then(function(raw) {
        var data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch (e) {
          // A non-JSON error is a whole HTML page (maintenance, or the
          // hosting's own "too large" / "busy" page): never show its markup.
          if (!res.ok) data = { error: hepiStatusMessage(res.status) };
          else throw new Error("Server mengirim respons yang tidak valid.");
        }
        if (!res.ok) {
          var err = new Error((data && (data.error || data.pesan)) || res.statusText || "Request failed");
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    }).catch(function(error) {
      var isAbort = error && error.name === "AbortError";
      var isNetwork = !error || isAbort || error instanceof TypeError;
      var isTransientServer = error && [408, 429, 500, 502, 503, 504].indexOf(error.status) !== -1;
      if ((isNetwork || isTransientServer) && attempt < retryCount) {
        return new Promise(function(resolve) {
          setTimeout(function() { resolve(request(attempt + 1)); }, 300 * Math.pow(2, attempt));
        });
      }

      if (isAbort) {
        var timeoutError = new Error("Koneksi terlalu lama. Periksa jaringan lalu coba lagi.");
        timeoutError.code = "HEPI_TIMEOUT";
        timeoutError.cause = error;
        throw timeoutError;
      }
      if (isNetwork) {
        var networkError = new Error(navigator.onLine === false
          ? "Perangkat sedang offline. Periksa koneksi internet lalu coba lagi."
          : "Koneksi ke server gagal. Coba lagi beberapa saat.");
        networkError.code = "HEPI_NETWORK";
        networkError.cause = error;
        throw networkError;
      }
      throw error;
    }).finally(function() {
      if (timer) clearTimeout(timer);
    });
  }

  return request(0);
}

function hepiStatusMessage(status) {
  if (status === 401) return "Login dulu.";
  if (status === 413) return "File terlalu besar untuk dikirim. Kecilkan ukuran foto atau PDF, lalu coba lagi.";
  if (status === 429) return "Terlalu banyak permintaan. Coba lagi sebentar.";
  if (status === 503) return "Website sedang dalam perbaikan. Coba lagi beberapa saat lagi.";
  if (status === 502 || status === 504) return "Server sedang sibuk. Coba lagi beberapa saat lagi.";
  return "Permintaan gagal (kode " + status + "). Coba lagi.";
}

// A random ID for one save. The page keeps it until the save succeeds, so
// when a slow connection makes the phone send the same save again, the
// server recognises it and does not save twice.
function hepiRequestId() {
  var bytes = new Uint8Array(16);
  if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
  else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.prototype.map.call(bytes, function(b) { return ("0" + b.toString(16)).slice(-2); }).join("");
}

// On phones the queue tables (Form Listing, Review Form, Revisi) are shown
// as cards (see .queueTable in styles-v2.css); each cell gets its column
// name from the table head so the card can show "Status: Menunggu".
(function () {
  function labelTables(root) {
    if (!root || !root.querySelectorAll) return;
    Array.prototype.forEach.call(root.querySelectorAll("table.queueTable"), function (table) {
      var heads = Array.prototype.map.call(table.querySelectorAll("thead th"), function (th) {
        return th.textContent.trim();
      });
      Array.prototype.forEach.call(table.querySelectorAll("tbody tr"), function (tr) {
        Array.prototype.forEach.call(tr.children, function (td, i) {
          if (heads[i] && !td.hasAttribute("data-label")) td.setAttribute("data-label", heads[i]);
        });
      });
    });
  }
  function start() {
    labelTables(document.body);
    if (typeof MutationObserver !== "function") return;
    new MutationObserver(function (records) {
      records.forEach(function (record) {
        Array.prototype.forEach.call(record.addedNodes, function (node) {
          if (node.nodeType === 1) labelTables(node.matches && node.matches("table.queueTable") ? node.parentNode : node);
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

if ("serviceWorker" in navigator) {
  // server.js rewrites this literal path to a content-hashed
  // /assets/<hash>/sw-v2.js URL when serving this file. Register immediately
  // so push-client.js never needs to race a second registration on Android.
  window.hepiServiceWorkerReady = navigator.serviceWorker.register("/sw-v2.js", { scope: "/" })
    .catch(function(error) {
      console.error("[push] service worker registration failed", error);
      throw error;
    });
}
