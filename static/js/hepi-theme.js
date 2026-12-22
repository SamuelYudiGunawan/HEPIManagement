/* Dark mode. Loaded in <head> of every page (server.js adds it) so the page
   never flashes white first. The choice is kept per phone, like the text
   size: "light" (default), "dark", or "auto" (follow the phone's setting).

   Dark mode inverts the page's colors and turns photos, PDFs and the photo
   viewer back, so every page (including parts drawn by scripts) is covered
   without a second set of colors for each page. */
(function () {
  "use strict";

  var KEY = "hepi_theme";
  var DARK_STATUS_BAR = "#101418";
  var D = 'html[data-theme="dark"]';
  var CSS = [
    D + " { filter: invert(1) hue-rotate(180deg); background: #f4f6f9; }",
    // Real-world colors stay as they are.
    D + " img, " + D + " video, " + D + " canvas, " + D + " iframe, " + D + " object, " + D + " embed, " + D + " .previewModal { filter: invert(1) hue-rotate(180deg); }",
    // The photo viewer is already turned back as a whole; its photos must not be turned twice.
    D + " .previewModal img, " + D + " .previewModal video, " + D + " .previewModal canvas, " + D + " .previewModal iframe { filter: none; }",
    // Dim backdrops behind pop-ups stay dark after the colors are turned.
    D + " .sold-modal { background: rgba(255,255,255,.6) !important; }"
  ].join("\n");

  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  var statusBar = null;
  var statusBarLight = "";

  function stored() {
    var value = "";
    try { value = localStorage.getItem(KEY) || ""; } catch (e) {}
    return value === "dark" || value === "auto" ? value : "light";
  }

  function addStyle() {
    if (document.getElementById("hepiThemeStyle")) return;
    var style = document.createElement("style");
    style.id = "hepiThemeStyle";
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function apply(pref) {
    var dark = pref === "dark" || (pref === "auto" && !!media && media.matches);
    var root = document.documentElement;
    // No color-scheme: dark here. The browser would then draw default text
    // and form controls light, and the inversion would turn them dark again.
    if (dark) root.setAttribute("data-theme", "dark");
    else root.removeAttribute("data-theme");
    // The phone's status bar color (installed app).
    if (!statusBar) {
      statusBar = document.querySelector('meta[name="theme-color"]');
      if (statusBar) statusBarLight = statusBar.getAttribute("content") || "";
    }
    if (statusBar) statusBar.setAttribute("content", dark ? DARK_STATUS_BAR : statusBarLight);
  }

  function set(pref) {
    pref = pref === "dark" || pref === "auto" ? pref : "light";
    try {
      if (pref === "light") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, pref);
    } catch (e) {}
    apply(pref);
  }

  addStyle();
  apply(stored());
  if (media) {
    var follow = function () { if (stored() === "auto") apply("auto"); };
    if (media.addEventListener) media.addEventListener("change", follow);
    else if (media.addListener) media.addListener(follow);
  }
  // The theme-color tag may come after this script in <head>.
  document.addEventListener("DOMContentLoaded", function () { apply(stored()); });

  window.hepiTheme = { get: stored, set: set };
})();
