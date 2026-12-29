/* Dark mode. Loaded in <head> of every page (server.js adds it) so the page
   never flashes white first. The choice is kept per phone, like the text
   size: "light" (default), "dark", or "auto" (follow the phone's setting).

   Dark mode reads the colors of every page's own CSS and draws a dark copy
   of them, so every page (including parts drawn by scripts) is covered
   without a second set of colors for each page:
   - backgrounds and borders that are light become dark (white cards become
     dark slate, pale badges become a dark shade of the same color),
   - text that is dark becomes light, keeping its color (blue stays blue),
   - colors that are already dark or strong (blue buttons) stay as they are,
   - photos and videos are never touched.
   Inline style="" colors and styles added later by scripts are handled the
   same way. Switching back to light puts every original color back. */
(function () {
  "use strict";

  var KEY = "hepi_theme";
  var DARK_STATUS_BAR = "#0f1318";
  var D = 'html[data-theme="dark"]';
  var MARK = "data-hepi-dark";

  // Page background (#f4f6f9 in every page) becomes the darkest layer;
  // white cards sit one step lighter on top of it.
  var PAGE_BG_IN = "244,246,249";
  var PAGE_BG_OUT = "rgb(15, 19, 24)";

  // Rules on top of the automatic colors, for things a color swap alone
  // cannot get right. Only active in dark mode.
  var TUNE_CSS = [
    D + " { color-scheme: dark; background: #0f1318; }",
    D + " body { background: #0f1318; }",
    // Pop-ups sit a step above the cards behind them.
    D + " .cmPanel, " + D + " .sold-box, " + D + " .previewBox, " + D + " .notificationPanel { background-color: #232a33; }",
    // The bars on Dashboard and History: pale fills count as text, so they would stay pale and
    // outshine the chosen month.
    D + " .dbBar:not(.on) { fill: #34485f; }",
    D + " .dbLine { stroke: #3a4550; }"
  ].join("\n");

  // CSS properties that hold colors, and how each kind is changed.
  var PROPS = [
    ["color", "fg"],
    ["background-color", "bg"],
    ["background-image", "img"],
    ["border-top-color", "line"],
    ["border-right-color", "line"],
    ["border-bottom-color", "line"],
    ["border-left-color", "line"],
    ["outline-color", "line"],
    ["column-rule-color", "line"],
    ["box-shadow", "shadow"],
    ["text-shadow", "shadow"],
    ["caret-color", "fg"],
    ["text-decoration-color", "fg"],
    ["-webkit-text-fill-color", "fg"],
    ["fill", "fg"],
    ["stroke", "fg"]
  ];
  var KIND = {};
  PROPS.forEach(function (p) { KIND[p[0]] = p[1]; });

  // ---------- color math (OKLab, so "light" and "dark" match the eye) ----------

  function toLinear(c) {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function fromLinear(c) {
    var v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return v * 255;
  }

  function toLab(r, g, b) {
    r = toLinear(r); g = toLinear(g); b = toLinear(b);
    var l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    var m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    var s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  function labToLinear(L, a, b) {
    var l = L + 0.3963377774 * a + 0.2158037573 * b;
    var m = L - 0.1055613458 * a - 0.0638541728 * b;
    var s = L - 0.0894841775 * a - 1.2914855480 * b;
    l = l * l * l; m = m * m * m; s = s * s * s;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ];
  }

  function inGamut(rgb) {
    return rgb[0] >= -0.0005 && rgb[0] <= 1.0005 && rgb[1] >= -0.0005 && rgb[1] <= 1.0005
      && rgb[2] >= -0.0005 && rgb[2] <= 1.0005;
  }

  // Lightness L, chroma C, hue h (radians) back to sRGB 0-255. When the
  // color cannot be shown, the chroma is lowered until it can.
  function fromLch(L, C, h) {
    var rgb = labToLinear(L, C * Math.cos(h), C * Math.sin(h));
    if (!inGamut(rgb)) {
      var lo = 0, hi = C;
      for (var i = 0; i < 14; i++) {
        var mid = (lo + hi) / 2;
        if (inGamut(labToLinear(L, mid * Math.cos(h), mid * Math.sin(h)))) lo = mid;
        else hi = mid;
      }
      rgb = labToLinear(L, lo * Math.cos(h), lo * Math.sin(h));
    }
    return rgb.map(function (c) { return Math.max(0, Math.min(255, Math.round(fromLinear(Math.max(0, Math.min(1, c)))))); });
  }

  var SLATE = 255 * Math.PI / 180; // hue given to grays: a calm blue-gray

  function isColorful(c) {
    var lab = toLab(c[0], c[1], c[2]);
    return Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]) >= 0.05;
  }

  // kind: fg (text), bg (backgrounds), line (borders), shadow.
  function mapColor(kind, r, g, b) {
    var lab = toLab(r, g, b);
    var L = lab[0];
    var C = Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]);
    var h = Math.atan2(lab[2], lab[1]);
    var gray = C < 0.02;
    var newL;
    if (kind === "fg") {
      // Dark text becomes light; text already light (white on a blue
      // button) stays. 0.656 is where the curve meets itself, so running
      // it twice changes nothing.
      if (L >= 0.656) return null;
      newL = Math.min(0.93, 1.093 - 0.667 * L);
      if (gray) { C = 0.008; h = SLATE; }
      return fromLch(newL, C, h);
    }
    // Backgrounds, borders and shadows: only light colors change.
    if (L <= 0.6) return null;
    if (kind === "shadow" && L < 0.8) return null;
    if (C >= 0.08) {
      // Strong colors (orange buttons, yellow badges) keep their color, a
      // shade darker so light text on them stays readable.
      newL = 0.6 - (L - 0.6) * 0.5;
    } else if (kind === "line") {
      newL = 0.335 + (1 - L) * 0.35;
    } else {
      // White is a card; pale grays and tints sit a little lighter, as
      // raised chips and buttons do on a dark page.
      newL = 0.245 + (1 - L) * 0.42;
    }
    if (gray) { C = 0.014; h = SLATE; }
    return fromLch(newL, C, h);
  }

  // ---------- reading CSS color values ----------

  var probe = null;
  function namedColor(word) {
    if (!probe) {
      try { probe = document.createElement("canvas").getContext("2d"); } catch (e) { probe = false; }
    }
    if (!probe) return null;
    probe.fillStyle = "#010203";
    probe.fillStyle = word;
    var v = probe.fillStyle;
    return v === "#010203" ? null : v;
  }

  function parseColor(token) {
    var t = token.toLowerCase();
    var m;
    if (t.charAt(0) === "#") {
      var hex = t.slice(1);
      if (hex.length === 3 || hex.length === 4) hex = hex.replace(/./g, "$&$&");
      if (hex.length !== 6 && hex.length !== 8) return null;
      return [
        parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16),
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      ];
    }
    if ((m = /^rgba?\(([^)]*)\)$/.exec(t))) {
      var parts = m[1].split(/[\s,\/]+/).filter(Boolean);
      if (parts.length < 3) return null;
      var rgb = parts.slice(0, 3).map(function (p) {
        return /%$/.test(p) ? parseFloat(p) * 2.55 : parseFloat(p);
      });
      var a = parts.length > 3 ? (/%$/.test(parts[3]) ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
      if (rgb.some(isNaN) || isNaN(a)) return null;
      return [rgb[0], rgb[1], rgb[2], a];
    }
    if ((m = /^hsla?\(([^)]*)\)$/.exec(t))) {
      var hp = m[1].split(/[\s,\/]+/).filter(Boolean);
      if (hp.length < 3) return null;
      var hh = parseFloat(hp[0]) / 360, ss = parseFloat(hp[1]) / 100, ll = parseFloat(hp[2]) / 100;
      var ha = hp.length > 3 ? (/%$/.test(hp[3]) ? parseFloat(hp[3]) / 100 : parseFloat(hp[3])) : 1;
      var q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss, pp = 2 * ll - q;
      var f = function (x) {
        x = (x % 1 + 1) % 1;
        if (x < 1 / 6) return pp + (q - pp) * 6 * x;
        if (x < 1 / 2) return q;
        if (x < 2 / 3) return pp + (q - pp) * (2 / 3 - x) * 6;
        return pp;
      };
      return [f(hh + 1 / 3) * 255, f(hh) * 255, f(hh - 1 / 3) * 255, ha];
    }
    if (/^[a-z]+$/.test(t)) {
      if (t === "currentcolor" || t === "transparent" || t === "inherit" || t === "initial"
        || t === "unset" || t === "none" || t === "revert") return null;
      var named = namedColor(t);
      return named ? parseColor(named) : null;
    }
    return null;
  }

  function formatColor(rgb, a) {
    a = Math.round(a * 1000) / 1000;
    return a >= 1
      ? "rgb(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ")"
      : "rgba(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ", " + a + ")";
  }

  var TOKEN = /rgba?\([^()]*\)|hsla?\([^()]*\)|#[0-9a-fA-F]{3,8}\b|\b[a-zA-Z]+\b/g;
  var cache = {};

  // The dark version of one property value, or null when there is nothing
  // to change (or it cannot be changed safely, like var() and url()).
  function darkValue(kind, value) {
    if (!value) return null;
    var key = kind + "|" + value;
    if (key in cache) return cache[key];
    var out = null;
    if (!/var\(|url\(|env\(/i.test(value) && (kind !== "img" || /gradient\(/i.test(value))) {
      var colorKind = kind === "img" ? "bg" : kind;
      var changed = false;
      var next = value.replace(TOKEN, function (token) {
        var c = parseColor(token);
        if (!c || c[3] === 0) return token;
        var rgb;
        if (colorKind === "bg" && Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) === PAGE_BG_IN) {
          changed = true;
          return c[3] >= 1 ? PAGE_BG_OUT : PAGE_BG_OUT.replace("rgb(", "rgba(").replace(")", ", " + c[3] + ")");
        }
        // The dim layer behind pop-ups barely shows on a dark page, so it
        // is made a little darker.
        if (colorKind === "bg" && c[0] < 60 && c[1] < 60 && c[2] < 60 && c[3] >= 0.2 && c[3] < 0.75) {
          changed = true;
          return formatColor([Math.round(c[0]), Math.round(c[1]), Math.round(c[2])], Math.min(0.78, c[3] + 0.25));
        }
        // Colored glows look like neon on a dark page: much softer.
        if (colorKind === "shadow" && c[3] > 0.12 && isColorful(c)) {
          changed = true;
          return formatColor([Math.round(c[0]), Math.round(c[1]), Math.round(c[2])], c[3] * 0.4);
        }
        rgb = mapColor(colorKind, c[0], c[1], c[2]);
        if (!rgb) return token;
        changed = true;
        return formatColor(rgb, c[3]);
      });
      out = changed ? next : null;
    }
    cache[key] = out;
    return out;
  }

  // ---------- page CSS ----------

  // The color declarations of one rule. A value that is not changed is
  // still copied, so the dark copy keeps the page's own order of rules.
  function colorDecls(style, allProps) {
    var out = "";
    var i, prop, value, kind, dark;
    if (allProps) {
      // Keyframes are replaced as a whole, so every property is kept.
      for (i = 0; i < style.length; i++) {
        prop = style[i];
        value = style.getPropertyValue(prop);
        kind = KIND[prop];
        dark = kind ? darkValue(kind, value) : null;
        out += prop + ":" + (dark || value) + ";";
      }
      return out;
    }
    var any = false;
    for (i = 0; i < PROPS.length; i++) {
      prop = PROPS[i][0];
      value = style.getPropertyValue(prop);
      if (!value) continue;
      kind = PROPS[i][1];
      // A picture (url) cannot be copied: its address would point
      // somewhere else from here.
      if (kind === "img" && /url\(/i.test(value)) continue;
      dark = darkValue(kind, value);
      if (dark) any = true;
      out += prop + ":" + (dark || value) + (style.getPropertyPriority(prop) ? " !important" : "") + ";";
    }
    return any ? out : "";
  }

  function hasDarkColor(style) {
    for (var i = 0; i < style.length; i++) {
      var kind = KIND[style[i]];
      if (kind && darkValue(kind, style.getPropertyValue(style[i]))) return true;
    }
    return false;
  }

  function walk(rules) {
    var out = "";
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      var inner;
      try {
        if (r.type === 1) {
          var decls = colorDecls(r.style, false);
          if (decls) out += r.selectorText + "{" + decls + "}\n";
        } else if (r.type === 4) {
          inner = walk(r.cssRules);
          if (inner) out += "@media " + r.media.mediaText + "{\n" + inner + "}\n";
        } else if (r.type === 12) {
          inner = walk(r.cssRules);
          if (inner) out += "@supports " + r.conditionText + "{\n" + inner + "}\n";
        } else if (r.type === 3 && r.styleSheet) {
          out += walk(r.styleSheet.cssRules);
        } else if (r.type === 7) {
          var frames = "", colored = false;
          for (var k = 0; k < r.cssRules.length; k++) {
            var f = r.cssRules[k];
            if (hasDarkColor(f.style)) colored = true;
            frames += f.keyText + "{" + colorDecls(f.style, true) + "}";
          }
          if (colored) out += "@keyframes " + r.name + "{" + frames + "}\n";
        }
      } catch (e) {}
    }
    return out;
  }

  var darkSheets = []; // [source node, its dark copy]
  var dark = false;

  function copyFor(node) {
    for (var i = 0; i < darkSheets.length; i++) {
      if (darkSheets[i][0] === node) return darkSheets[i];
    }
    return null;
  }

  // Draws (or redraws) the dark copy of one <style> or <link> sheet, placed
  // right after it so the page's order of rules is kept.
  function processSheet(node) {
    if (!node || node.hasAttribute(MARK) || node.id === "hepiThemeStyle") return;
    var sheet = node.sheet;
    if (!sheet) return;
    var css = "";
    try { css = walk(sheet.cssRules); } catch (e) { return; } // another site's sheet
    var pair = copyFor(node);
    if (!pair) {
      if (!css) return;
      var copy = document.createElement("style");
      copy.setAttribute(MARK, "");
      pair = [node, copy];
      darkSheets.push(pair);
    }
    if (pair[1].textContent !== css) pair[1].textContent = css;
    if (pair[1].previousSibling !== node && node.parentNode) node.parentNode.insertBefore(pair[1], node.nextSibling);
    pair[1].disabled = !dark;
  }

  function processAllSheets() {
    var nodes = document.querySelectorAll('style, link[rel~="stylesheet"]');
    for (var i = 0; i < nodes.length; i++) processSheet(nodes[i]);
  }

  // ---------- inline style="" colors ----------

  var inline = new WeakMap(); // element -> { attr, props: { prop: [original, dark] } }

  function fixInline(el) {
    var attr = el.getAttribute("style");
    if (!attr) return;
    var rec = inline.get(el);
    if (rec && rec.attr === attr) return;
    if (!rec) {
      rec = { attr: "", props: {} };
      inline.set(el, rec);
    }
    var st = el.style;
    for (var i = 0; i < PROPS.length; i++) {
      var prop = PROPS[i][0];
      var value = st.getPropertyValue(prop);
      if (!value) continue;
      var known = rec.props[prop];
      if (known && known[1] === value) continue; // already the dark one
      var out = darkValue(PROPS[i][1], value);
      if (!out) continue;
      st.setProperty(prop, out, st.getPropertyPriority(prop));
      rec.props[prop] = [value, st.getPropertyValue(prop)];
    }
    rec.attr = el.getAttribute("style") || "";
  }

  function fixInlineIn(root) {
    if (root.nodeType !== 1) return;
    if (root.hasAttribute("style")) fixInline(root);
    var list = root.querySelectorAll("[style]");
    for (var i = 0; i < list.length; i++) fixInline(list[i]);
  }

  function restoreInline() {
    var list = document.querySelectorAll("[style]");
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      var rec = inline.get(el);
      if (!rec) continue;
      for (var prop in rec.props) {
        var pair = rec.props[prop];
        if (el.style.getPropertyValue(prop) === pair[1]) {
          el.style.setProperty(prop, pair[0], el.style.getPropertyPriority(prop));
        }
      }
      inline.delete(el);
    }
  }

  // ---------- watching the page ----------

  function isSheetNode(n) {
    return n.nodeName === "STYLE" || (n.nodeName === "LINK" && /\bstylesheet\b/i.test(n.rel || ""));
  }

  function watchSheet(n) {
    if (n.nodeName === "LINK" && !n.sheet) {
      n.addEventListener("load", function () { if (dark) processSheet(n); });
    } else {
      processSheet(n);
    }
  }

  var observer = window.MutationObserver ? new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (rec.type === "attributes") {
        fixInline(rec.target);
        continue;
      }
      var target = rec.target;
      // Text put into a <style> after it was added.
      if (target.nodeName === "STYLE" && !target.hasAttribute(MARK)) processSheet(target);
      for (var j = 0; j < rec.addedNodes.length; j++) {
        var n = rec.addedNodes[j];
        if (n.nodeType !== 1) continue;
        if (isSheetNode(n)) {
          watchSheet(n);
          continue;
        }
        fixInlineIn(n);
        if (n.querySelector && n.querySelector("style, link")) {
          var inner = n.querySelectorAll('style, link[rel~="stylesheet"]');
          for (var k = 0; k < inner.length; k++) watchSheet(inner[k]);
        }
      }
    }
  }) : null;

  function startDark() {
    processAllSheets();
    if (document.body) fixInlineIn(document.body);
    if (observer) {
      observer.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ["style"]
      });
    }
  }

  function stopDark() {
    if (observer) {
      observer.takeRecords();
      observer.disconnect();
    }
    for (var i = 0; i < darkSheets.length; i++) darkSheets[i][1].disabled = true;
    restoreInline();
  }

  // ---------- the setting ----------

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
    style.textContent = TUNE_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function apply(pref) {
    var want = pref === "dark" || (pref === "auto" && !!media && media.matches);
    var root = document.documentElement;
    if (want !== dark) {
      dark = want;
      if (dark) {
        root.setAttribute("data-theme", "dark");
        startDark();
      } else {
        root.removeAttribute("data-theme");
        stopDark();
      }
    }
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
