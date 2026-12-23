// The pop-up for an unread Penting announcement (Pengumuman Kantor), shown
// once when the app is opened, on whatever page. server.js adds this script
// to every page. The announcements come with the menu badges
// (hepiAuth.getMenuInfo, /api/me/badges); "Sudah baca" marks one read on the
// server, so it does not come back on another phone either.
//
// It brings its own styles: Cari Listing does not load styles-v2.css.
(function () {
  "use strict";

  var CSS = ""
    + ".haBack { position: fixed; inset: 0; z-index: 100000; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; background: rgba(15, 23, 42, .6); }"
    + ".haBox { width: 100%; max-width: 480px; max-height: 88vh; display: flex; flex-direction: column; background: #fff; border-radius: 16px; overflow: hidden; box-shadow: 0 18px 50px rgba(0, 0, 0, .35); font-family: inherit; text-align: left; }"
    + ".haHead { padding: 14px 18px; background: #c62828; color: #fff; font-size: 15px; font-weight: 800; }"
    + ".haBody { padding: 16px 18px; overflow-y: auto; font-size: 16px; line-height: 1.5; color: #263238; }"
    + ".haTitle { font-size: 1.2em; font-weight: 800; line-height: 1.3; color: #0d47a1; overflow-wrap: anywhere; }"
    + ".haMeta { margin-top: 3px; font-size: .85em; color: #607d8b; }"
    + ".haText { margin-top: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }"
    + ".haText a { color: #1565c0; }"
    + ".haBody img { display: block; width: 100%; margin-top: 12px; border-radius: 10px; background: #eceff1; }"
    + ".haFoot { padding: 12px 18px 16px; border-top: 1px solid #eceff1; }"
    + "button.haOk { display: block; width: 100% !important; min-height: 48px !important; margin: 0 !important; padding: 10px 14px !important; border: 0 !important; border-radius: 12px !important; background: #1565c0 !important; color: #fff !important; font-weight: 800 !important; font-size: 16px !important; box-shadow: none !important; transform: none !important; cursor: pointer; }"
    + "html[data-text-size=large] .haBody { font-size: 19px; } html[data-text-size=xlarge] .haBody { font-size: 22px; }"
    + "html[data-text-size=large] .haOk { font-size: 19px !important; } html[data-text-size=xlarge] .haOk { font-size: 22px !important; }";

  var showing = false;
  // Answered on this page already: the badges may still be the old ones.
  var done = {};

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
  }

  // Text with its web addresses tappable (a meeting link, for example).
  function linked(text) {
    return esc(text).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, function (url) {
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + "</a>";
    });
  }

  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
  }

  function show(item) {
    showing = true;
    if (!document.getElementById("haStyle")) {
      var style = document.createElement("style");
      style.id = "haStyle";
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    var back = document.createElement("div");
    back.className = "haBack";
    back.innerHTML = '<div class="haBox" role="dialog" aria-modal="true" aria-labelledby="haTitle">'
      + '<div class="haHead">Pengumuman penting</div>'
      + '<div class="haBody"><div class="haTitle" id="haTitle">' + esc(item.judul) + "</div>"
      + '<div class="haMeta">' + esc([item.nama, when(item.createdAt)].filter(Boolean).join(" · ")) + "</div>"
      + '<div class="haText">' + linked(item.isi) + "</div>"
      + (item.fotoIds || []).map(function (id, i) {
        return '<img loading="lazy" alt="Foto ' + (i + 1) + '" src="https://lh3.googleusercontent.com/d/' + encodeURIComponent(id) + '=w1000">';
      }).join("")
      + "</div>"
      + '<div class="haFoot"><button type="button" class="haOk">Sudah baca</button></div></div>';
    document.body.appendChild(back);
    var button = back.querySelector(".haOk");
    button.focus({ preventScroll: true });
    button.addEventListener("click", function () {
      done[item.id] = true;
      back.remove();
      showing = false;
      window.hepiApi("/api/pengumuman/read", { body: { ids: [item.id] } }).then(function () {
        if (window.hepiAuth.refreshMenuInfo) window.hepiAuth.refreshMenuInfo();
      }).catch(function () {
        // Not marked: it shows again the next time the app is opened.
      });
      check();
    });
  }

  function check() {
    // The page itself opens unread Penting ones.
    if (showing || location.pathname === "/pengumuman" || !window.hepiAuth || !window.hepiAuth.getMenuInfo) return;
    var items = window.hepiAuth.getMenuInfo().penting || [];
    for (var i = 0; i < items.length; i++) {
      if (!done[items[i].id]) { show(items[i]); return; }
    }
  }

  window.hepiAnnounce = { linked: linked };
  // Fired by hepi-auth.js whenever the badges have been (re)loaded.
  window.addEventListener("hepi:navstate", check);
  check();
})();
