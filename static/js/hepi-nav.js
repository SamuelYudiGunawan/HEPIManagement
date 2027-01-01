/* Role menu: a bottom bar with a Menu sheet on phones, a sidebar on
   computers. Runs only when /api/me says this account uses the new menu
   (FEATURE_NAV preview/on); otherwise the old top links stay as they are.

   The server decides which pages a role has (session.nav.pages); this file
   only draws them. Each phone keeps its own choice of bottom-bar items,
   like the text size. */
(function () {
  "use strict";

  var MODE_KEY = "hepi_navMode";
  var BAR_KEY_PREFIX = "hepi_navBar:";
  var TEXT_SIZE_KEY = "hepi_textSize";
  // "on" adds "Hubungi <nama>" and the agent's own number when a narrative
  // is copied, shared or shown. Off unless the agent turns it on.
  var CONTACT_KEY = "hepi_myContact";
  // Cari Listing's cards: "ringkas" (default) or "lengkap" (the old card).
  var CARD_KEY = "hepi_cardStyle";
  var MAX_BAR = 4;
  var SIDEBAR_MIN_WIDTH = 1024;

  var ICONS = {
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.8-4.8"/>',
    plus: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8.5v7M8.5 12h7"/>',
    edit: '<path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3"/><path d="M13.5 7.5l3 3"/>',
    review: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="M9 14.5l2 2 4-4"/>',
    upload: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/><path d="M7 9l5-5 5 5"/><path d="M12 4v12"/>',
    database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    chart: '<path d="M4 20v-7h4v7M10 20V8h4v12M16 20V4h4v16"/><path d="M3 20h18"/>',
    trophy: '<path d="M8 21h8M12 17v4"/><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H5a2 2 0 0 0 0 4h2M17 6h2a2 2 0 0 1 0 4h-2"/>',
    history: '<path d="M12 8v4l2.5 2.5"/><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3 4v4h4"/>',
    pin: '<circle cx="12" cy="10" r="3"/><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
    userplus: '<circle cx="9" cy="8" r="4"/><path d="M3 21v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1"/><path d="M19 8v6M16 11h6"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21 20v-1a5 5 0 0 0-3.5-4.8"/>',
    home: '<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
    clipboard: '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1.5"/><path d="M9 12h6M9 16h4"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
    logout: '<path d="M14 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-2"/><path d="M10 12h11M18 9l3 3-3 3"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    textsize: '<path d="M4 7V5h11v2M9.5 5v14M7.5 19h4"/><path d="M14 13v-1h6v1M17 12v7M16 19h2"/>',
    adjust: '<circle cx="6" cy="10" r="2"/><path d="M6 4v4M6 12v8"/><circle cx="12" cy="16" r="2"/><path d="M12 4v10M12 18v2"/><circle cx="18" cy="7" r="2"/><path d="M18 4v1M18 9v11"/>',
    tick: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h2M14 14h2M8 17h2"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
    message: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12.5h5"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
    todo: '<path d="M4 6.2l1.6 1.6L8.4 5M4 12.7l1.6 1.6 2.8-2.8M4 19.2l1.6 1.6 2.8-2.8"/><path d="M12 6.5h8M12 13h8M12 19.5h8"/>',
    megaphone: '<path d="M4 10v4a1 1 0 0 0 1 1h3l9 4V5L8 9H5a1 1 0 0 0-1 1z"/><path d="M8 15v3.5a1.5 1.5 0 0 0 3 0v-2.2"/><path d="M20 10v4"/>',
    map: '<path d="M9 4L3.5 6v14L9 18l6 2 5.5-2V4L15 6z"/><path d="M9 4v14M15 6v14"/>',
    calculator: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M8.5 7.5h7"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01" stroke-width="2.4"/>',
    trend: '<path d="M4 4v16h16"/><path d="M7.5 14.5l3.5-4 3 2.5 5-6"/>',
    heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.3M12 18.2v2.3M3.5 12h2.3M18.2 12h2.3M6 6l1.6 1.6M16.4 16.4L18 18M18 6l-1.6 1.6M7.6 16.4L6 18"/>',
    flag: '<path d="M5.5 21V4"/><path d="M5.5 4.5h12l-2.5 4 2.5 4h-12"/>',
    coach: '<path d="M4 5h16v11H9l-5 4z"/><path d="M12 7.3l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z"/>',
    fix: '<path d="M4 6h9M4 11h6M4 16h4"/><path d="M11 20h3l6.3-6.3a1.8 1.8 0 0 0-2.6-2.6L11.5 17.2z"/>'
  };

  // Every menu item. An item shows only when the server lists one of its
  // pages for this account, so later pages (Leads, Pemilik, Log Harian) can
  // be listed here before they exist.
  var ITEMS = [
    { id: "cari", pages: ["/"], label: "Cari Listing", short: "Cari", group: "listing", icon: "search" },
    { id: "peta", pages: ["/peta"], label: "Peta", short: "Peta", group: "listing", icon: "map" },
    { id: "favorit", pages: ["/favorit"], label: "Favorit", short: "Favorit", group: "listing", icon: "heart" },
    { id: "tambah", pages: ["/form-listing"], label: "Tambah Listing", short: "Tambah", group: "listing", icon: "plus" },
    { id: "revisi", pages: ["/revisi-listing"], label: "Revisi", short: "Revisi", group: "listing", icon: "edit" },
    { id: "review", pages: ["/form-listing-review", "/revisi-review"], label: "Review", short: "Review", group: "listing", icon: "review", badge: "review" },
    { id: "input", pages: ["/inputlisting"], label: "Input Listing", short: "Input", group: "listing", icon: "upload" },
    { id: "import", pages: ["/import-monitor"], label: "Monitor Import", short: "Import", group: "listing", icon: "database" },
    { id: "leads", pages: ["/leads"], label: "Leads", short: "Leads", group: "klien", icon: "users" },
    { id: "kebutuhan", pages: ["/kebutuhan"], label: "Kebutuhan Buyer", short: "Kebutuhan", group: "klien", icon: "target" },
    { id: "jadwal", pages: ["/jadwal"], label: "Jadwal Survey", short: "Jadwal", group: "klien", icon: "calendar" },
    { id: "pemilik", pages: ["/pemilik"], label: "Pemilik", short: "Pemilik", group: "klien", icon: "home" },
    { id: "kalkulator", pages: ["/kalkulator"], label: "Kalkulator KPR", short: "KPR", group: "klien", icon: "calculator" },
    { id: "pengingat", pages: ["/pengingat"], label: "Pengingat", short: "Pengingat", group: "harian", icon: "todo", badge: "pengingat" },
    { id: "pengumuman", pages: ["/pengumuman"], label: "Pengumuman", short: "Info", group: "harian", icon: "megaphone", badge: "pengumuman" },
    { id: "target", pages: ["/target"], label: "Target", short: "Target", group: "harian", icon: "flag" },
    { id: "coach", pages: ["/coach"], label: "Coach AI", short: "Coach", group: "harian", icon: "coach" },
    { id: "aktivitas", pages: ["/activity"], label: "Aktivitas", short: "Aktivitas", group: "harian", icon: "chart" },
    { id: "logharian", pages: ["/log-harian"], label: "Log Harian", short: "Log", group: "harian", icon: "clipboard" },
    // Super codes only: the adminkantor form, read-only.
    { id: "logharianform", pages: ["/log-harian/form"], label: "Form Log Harian", short: "Form Log", group: "harian", icon: "clipboard" },
    { id: "skor", pages: ["/scores"], label: "Skor", short: "Skor", group: "harian", icon: "trophy" },
    { id: "history", pages: ["/history"], label: "History", short: "History", group: "harian", icon: "history" },
    // Shown only while the weekly meeting check-in is open.
    { id: "absen", pages: ["/absen"], label: "Absen", short: "Absen", group: "harian", icon: "pin", meetingOnly: true },
    { id: "closing", pages: ["/closing"], label: "Closing", short: "Closing", group: "harian", icon: "check" },
    // Super codes only.
    { id: "dashboard", pages: ["/dashboard"], label: "Dashboard", short: "Dashboard", group: "manajemen", icon: "trend" },
    { id: "koreksi", pages: ["/koreksi"], label: "Koreksi Aktivitas & Absen", short: "Koreksi", group: "manajemen", icon: "fix" },
    { id: "pengaturan", pages: ["/pengaturan"], label: "Pengaturan", short: "Atur", group: "manajemen", icon: "settings" },
    { id: "kelola", pages: ["/kelola-agen"], label: "Kelola Agen", short: "Agen", group: "manajemen", icon: "userplus" },
    { id: "saran", pages: ["/saran"], label: "Kirim Saran", short: "Saran", group: "lainnya", icon: "message" }
  ];

  var GROUPS = [
    ["listing", "Listing"],
    ["klien", "Klien"],
    ["harian", "Kerja harian"],
    ["manajemen", "Manajemen"],
    ["lainnya", "Lainnya"]
  ];

  var PAGE_TITLES = {
    "/form-listing-review": "Review Form",
    "/revisi-review": "Review Revisi"
  };

  var DEFAULT_BAR = {
    agent: ["cari", "pengingat", "leads", "aktivitas"],
    admin: ["cari", "pengingat", "leads", "aktivitas"],
    "super": ["cari", "pengingat", "leads", "aktivitas"],
    adminkantor: ["cari", "review", "input", "logharian"]
  };
  // Takes a default item's own place while that item is switched off, so
  // rolling Pengingat back also brings the old bar back.
  var BAR_STAND_IN = { pengingat: "tambah" };
  // Fills the bar while a default item does not exist yet.
  var FALLBACK_BAR = ["cari", "tambah", "aktivitas", "review", "input", "skor", "history", "revisi"];

  var ROLE_LABELS = {
    "super": "Akses penuh",
    admin: "Admin",
    adminkantor: "Admin kantor",
    agent: "Agen"
  };

  var TEXT_SIZES = [["normal", "Normal"], ["large", "Besar"], ["xlarge", "Lebih besar"]];
  var THEMES = [["light", "Terang"], ["dark", "Gelap"], ["auto", "Ikuti HP"]];
  var CARD_STYLES = [["ringkas", "Ringkas"], ["lengkap", "Lengkap"]];

  var session = null;
  var nav = null;
  var sheetOpen = false;
  var editing = false;
  var editNote = "";
  var built = false;

  // ---------- small helpers ----------

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function icon(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (ICONS[name] || "") + "</svg>";
  }

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function storageSet(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) {}
  }

  function currentPath() {
    return window.location.pathname.replace(/\/+$/, "") || "/";
  }

  function hasPage(page) {
    return !!nav && (nav.pages || []).indexOf(page) >= 0;
  }

  function meetingOpen() {
    return !!(window.hepiAuth && window.hepiAuth.isAttendanceVisible && window.hepiAuth.isAttendanceVisible());
  }

  function itemById(id) {
    for (var i = 0; i < ITEMS.length; i++) if (ITEMS[i].id === id) return ITEMS[i];
    return null;
  }

  function itemHref(item) {
    for (var i = 0; i < item.pages.length; i++) if (hasPage(item.pages[i])) return item.pages[i];
    return item.pages[0];
  }

  function itemVisible(item) {
    if (item.meetingOnly && !meetingOpen()) return false;
    for (var i = 0; i < item.pages.length; i++) if (hasPage(item.pages[i])) return true;
    return false;
  }

  function visibleItems() {
    return ITEMS.filter(itemVisible);
  }

  function currentItem() {
    var path = currentPath();
    for (var i = 0; i < ITEMS.length; i++) {
      if (ITEMS[i].pages.indexOf(path) >= 0) return ITEMS[i];
    }
    return null;
  }

  function pinnable(item) {
    return !item.meetingOnly;
  }

  function counts() {
    return (window.hepiAuth && window.hepiAuth.getQueueCounts && window.hepiAuth.getQueueCounts()) || {};
  }

  // Pengingat items and unread announcements (/api/me/badges).
  function menuInfo() {
    return (window.hepiAuth && window.hepiAuth.getMenuInfo && window.hepiAuth.getMenuInfo()) || {};
  }

  function badgeCount(item) {
    if (item.badge === "review") {
      var c = counts();
      return (Number(c.forms) || 0) + (Number(c.revisions) || 0);
    }
    if (item.badge === "pengingat") return Number(menuInfo().pengingat) || 0;
    if (item.badge === "pengumuman") return Number(menuInfo().pengumuman) || 0;
    return 0;
  }

  var BADGE_TITLES = { review: "menunggu review", pengingat: "pengingat", pengumuman: "belum dibaca" };

  function badgeHtml(count, kind) {
    if (!count) return "";
    return '<span class="hnBadge" title="' + count + " " + (BADGE_TITLES[kind] || "menunggu") + '">' + (count > 99 ? "99+" : count) + "</span>";
  }

  // What is waiting behind the Menu tab. An unread announcement is already
  // one of the Pengingat items, so it is not counted a second time.
  function hiddenBadgeCount() {
    var onBar = barIds();
    var pengingat = itemById("pengingat");
    var hasPengingat = !!pengingat && itemVisible(pengingat);
    return visibleItems().reduce(function (sum, item) {
      if (onBar.indexOf(item.id) >= 0) return sum;
      if (item.badge === "pengumuman" && hasPengingat) return sum;
      return sum + badgeCount(item);
    }, 0);
  }

  // ---------- bottom bar choice (per phone, per agent) ----------

  function barKey() {
    return BAR_KEY_PREFIX + String((session && session.agentCode) || "").toUpperCase();
  }

  function storedBar() {
    var raw = storageGet(barKey());
    if (!raw) return null;
    try {
      var list = JSON.parse(raw);
      return Array.isArray(list) ? list : null;
    } catch (e) {
      return null;
    }
  }

  function defaultBar() {
    var wanted = (DEFAULT_BAR[nav.role] || DEFAULT_BAR.agent).map(function (id) {
      var item = itemById(id);
      return BAR_STAND_IN[id] && !(item && itemVisible(item)) ? BAR_STAND_IN[id] : id;
    });
    var ids = [];
    wanted.concat(FALLBACK_BAR).forEach(function (id) {
      var item = itemById(id);
      if (ids.length < MAX_BAR && item && pinnable(item) && itemVisible(item) && ids.indexOf(id) < 0) ids.push(id);
    });
    return ids;
  }

  function barIds() {
    var stored = storedBar();
    if (stored) {
      var valid = stored.filter(function (id) {
        var item = itemById(id);
        return item && pinnable(item) && itemVisible(item);
      }).slice(0, MAX_BAR);
      // A choice that no longer matches any page (role changed) falls back.
      if (valid.length || stored.length === 0) return valid;
    }
    return defaultBar();
  }

  function togglePin(id) {
    var ids = barIds().slice();
    var at = ids.indexOf(id);
    if (at >= 0) {
      ids.splice(at, 1);
      editNote = "";
    } else if (ids.length >= MAX_BAR) {
      editNote = "Maksimal " + MAX_BAR + " menu. Lepas salah satu dulu.";
      renderSheet();
      return;
    } else {
      ids.push(id);
      editNote = "";
    }
    storageSet(barKey(), JSON.stringify(ids));
    renderAll();
  }

  // ---------- text size ----------

  function currentTextSize() {
    if (window.hepiTextSize) return window.hepiTextSize.current();
    return storageGet(TEXT_SIZE_KEY) || "normal";
  }

  function setTextSize(size) {
    if (window.hepiTextSize) {
      window.hepiTextSize.apply(size);
    } else {
      if (size === "normal") document.documentElement.removeAttribute("data-text-size");
      else document.documentElement.setAttribute("data-text-size", size);
      storageSet(TEXT_SIZE_KEY, size);
    }
    renderAll();
  }

  function textSizeHtml() {
    var now = currentTextSize();
    return '<div class="hnSizes" role="group" aria-label="Ukuran teks">' + TEXT_SIZES.map(function (pair) {
      return '<button type="button" class="hnSizeBtn' + (pair[0] === now ? " on" : "") + '" data-hn-size="' + pair[0] + '" aria-pressed="' + (pair[0] === now) + '">' + pair[1] + "</button>";
    }).join("") + "</div>";
  }

  // ---------- dark mode (hepi-theme.js) ----------

  function currentTheme() {
    return window.hepiTheme ? window.hepiTheme.get() : "light";
  }

  function themeHtml() {
    if (!window.hepiTheme) return "";
    var now = currentTheme();
    return '<div class="hnRow"><span class="hnRowIcon">' + icon("moon") + "</span><span>Tampilan</span></div>"
      + '<div class="hnSizes" role="group" aria-label="Tampilan">' + THEMES.map(function (pair) {
        return '<button type="button" class="hnSizeBtn' + (pair[0] === now ? " on" : "") + '" data-hn-theme="' + pair[0] + '" aria-pressed="' + (pair[0] === now) + '">' + pair[1] + "</button>";
      }).join("") + "</div>";
  }

  // ---------- listing cards (Cari Listing) ----------

  // Ringkas unless this phone chose Lengkap. Accounts on the old menu have
  // no switch, so they keep the old (Lengkap) card.
  function cardStyle() {
    if (!document.documentElement.classList.contains("hnOn")) return "lengkap";
    return storageGet(CARD_KEY) === "lengkap" ? "lengkap" : "ringkas";
  }

  function cardStyleChanged() {
    var event;
    try { event = new CustomEvent("hepi:cardstyle", { detail: cardStyle() }); } catch (e) { return; }
    window.dispatchEvent(event);
  }

  function setCardStyle(style) {
    storageSet(CARD_KEY, style === "lengkap" ? "lengkap" : null);
    cardStyleChanged();
    renderAll();
  }

  function cardStyleHtml() {
    if (!hasPage("/")) return "";
    var now = cardStyle();
    return '<div class="hnRow"><span class="hnRowIcon">' + icon("grid") + "</span><span>Tampilan kartu listing</span></div>"
      + '<div class="hnSizes" role="group" aria-label="Tampilan kartu listing">' + CARD_STYLES.map(function (pair) {
        return '<button type="button" class="hnSizeBtn' + (pair[0] === now ? " on" : "") + '" data-hn-cards="' + pair[0] + '" aria-pressed="' + (pair[0] === now) + '">' + pair[1] + "</button>";
      }).join("") + "</div>"
      + (now === "ringkas"
        ? '<button type="button" class="hnRow hnRowBtn hnSubRow" data-hn-cardbtns><span class="hnRowIcon">' + icon("adjust") + "</span><span>Atur tombol kartu</span></button>"
        : "");
  }

  // The editor lives on Cari Listing (window.hepiCardButtons); from any
  // other page this opens Cari Listing with it.
  function editCardButtons() {
    if (window.hepiCardButtons && location.pathname === "/") {
      if (sheetOpen) closeSheet();
      window.hepiCardButtons.edit();
    } else {
      location.href = "/#atur-tombol-kartu";
    }
  }

  // ---------- "Hubungi" line in narratives ----------

  function contactOn() {
    return storageGet(CONTACT_KEY) === "on";
  }

  function formatPhone(hp) {
    var d = String(hp || "").replace(/\D/g, "");
    if (d.indexOf("62") === 0) d = "0" + d.slice(2);
    if (d.length < 8) return d;
    return d.replace(/(\d{4})(\d{4})(\d+)/, "$1-$2-$3");
  }

  // The agent can write their own text on the account (Menu > Ubah teks);
  // {nama} and {hp} are filled in. Empty means this default.
  var DEFAULT_CONTACT = "Hubungi {nama}\n{hp}";
  var CONTACT_MAX = 500;
  var CONTACT_MAX_LINES = 8;
  var contactEditing = false;
  var contactDraft = "";
  var contactNote = "";
  var contactSaving = false;

  function contactTemplate() {
    return String((session && session.contactTemplate) || "") || DEFAULT_CONTACT;
  }

  // Fill {nama} and {hp}. When the agent has no number in Data Agen, a
  // line with {hp} is dropped, unless it also has {nama}: then only the
  // empty brackets or trailing separator are tidied away.
  function fillContact(template) {
    var name = String((session && (session.nama || session.agentCode)) || "").trim();
    var hp = formatPhone(session && session.hp);
    var lines = String(template || "").replace(/\r\n?/g, "\n").split("\n").map(function (line) {
      var hadHp = /\{hp\}/i.test(line);
      var hadName = /\{nama\}/i.test(line);
      var out = line.replace(/\{nama\}/gi, name).replace(/\{hp\}/gi, hp);
      if (hadHp && !hp) {
        if (!hadName) return null;
        out = out.replace(/\(\s*\)|\[\s*\]/g, "").replace(/[\s:,\-–—|/]+$/, "").replace(/\s{2,}/g, " ");
      }
      return out.replace(/\s+$/, "");
    }).filter(function (line) { return line !== null; });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  // The agent's contact text, or "" when off.
  function contactFooter() {
    if (!session || !nav || nav.mode !== "new" || !contactOn()) return "";
    if (!String(session.nama || session.agentCode || "").trim()) return "";
    return fillContact(contactTemplate());
  }

  function contactHtml() {
    var on = contactOn();
    var preview = fillContact(contactTemplate()).split("\n")[0] || "";
    var html = '<button type="button" class="hnRow hnRowBtn hnSwitchRow" data-hn-contact role="switch" aria-checked="' + on + '">'
      + '<span class="hnRowIcon">' + icon("phone") + "</span>"
      + '<span class="hnRowText">Kontak saya di narasi<small>Tambah "' + esc(preview) + '…" saat copy dan share narasi</small></span>'
      + '<span class="hnSwitch" aria-hidden="true"></span></button>';
    if (!session || !session.contactEditable) return html;
    if (!contactEditing) {
      return html + '<button type="button" class="hnRow hnRowBtn hnSubRow" data-hn-contact-edit>'
        + '<span class="hnRowIcon">' + icon("edit") + "</span><span>Ubah teks kontak</span></button>";
    }
    var draft = contactDraft;
    return html + '<div class="hnContactBox">'
      + '<label class="hnContactLabel" for="hnContactText">Teks kontak</label>'
      + '<textarea id="hnContactText" class="hnContactText" data-hn-contact-text maxlength="' + CONTACT_MAX + '" rows="4">' + esc(draft) + "</textarea>"
      + '<span class="hnContactHint">{nama} diganti nama kamu, {hp} nomor HP kamu dari Data Agen. Boleh beberapa baris.</span>'
      + '<span class="hnContactLabel">Contoh di narasi</span>'
      + '<div class="hnContactPreview" data-hn-contact-preview>' + esc(fillContact(draft || DEFAULT_CONTACT)) + "</div>"
      + (contactNote ? '<span class="hnEditNote" role="status">' + esc(contactNote) + "</span>" : "")
      + '<div class="hnEditActions">'
      + '<button type="button" class="hnTextBtn" data-hn-contact-default>Pakai bawaan</button>'
      + '<button type="button" class="hnTextBtn" data-hn-contact-cancel>Batal</button>'
      + '<button type="button" class="hnPrimaryBtn" data-hn-contact-save' + (contactSaving ? " disabled" : "") + ">" + (contactSaving ? "Menyimpan..." : "Simpan") + "</button>"
      + "</div></div>";
  }

  function contactDraftError(text) {
    if (text.length > CONTACT_MAX) return "Maksimal " + CONTACT_MAX + " huruf.";
    if (text.split("\n").length > CONTACT_MAX_LINES) return "Maksimal " + CONTACT_MAX_LINES + " baris.";
    return "";
  }

  function saveContact() {
    if (contactSaving) return;
    var text = contactDraft.replace(/\r\n?/g, "\n").trim();
    // Saving the default text keeps the account on the default.
    if (text === DEFAULT_CONTACT) text = "";
    var problem = contactDraftError(text);
    if (problem) { contactNote = problem; renderAll(); return; }
    if (typeof window.hepiApi !== "function") return;
    contactSaving = true;
    contactNote = "";
    renderAll();
    window.hepiApi("/api/me/kontak", { body: { template: text } }).then(function (res) {
      session.contactTemplate = (res && res.template) || "";
      contactSaving = false;
      contactEditing = false;
      // Turn it on: writing the text means the agent wants it in narratives.
      storageSet(CONTACT_KEY, "on");
      renderAll();
    }).catch(function (err) {
      contactSaving = false;
      contactNote = (err && err.message) || "Gagal menyimpan.";
      renderAll();
    });
  }

  function onInput(event) {
    var el = event.target;
    if (!el || !el.hasAttribute || !el.hasAttribute("data-hn-contact-text")) return;
    contactDraft = el.value;
    var text = fillContact(contactDraft || DEFAULT_CONTACT);
    document.querySelectorAll("[data-hn-contact-preview]").forEach(function (box) { box.textContent = text; });
  }

  // A redraw while typing (badges, coming back to the app) must not lose
  // the cursor in the contact text.
  function keepContactFocus(draw) {
    var active = document.activeElement;
    var typing = active && active.hasAttribute && active.hasAttribute("data-hn-contact-text");
    var inSide = typing && !!active.closest("#hnSide");
    var start = typing ? active.selectionStart : 0;
    var end = typing ? active.selectionEnd : 0;
    draw();
    if (!typing) return;
    var again = document.querySelector((inSide ? "#hnSide" : "#hnSheet") + " [data-hn-contact-text]");
    if (!again) return;
    again.focus();
    try { again.setSelectionRange(start, end); } catch (e) {}
  }

  // ---------- drawing ----------

  function renderBar() {
    var bar = document.getElementById("hnBar");
    if (!bar) return;
    var here = currentItem();
    var html = barIds().map(function (id) {
      var item = itemById(id);
      var on = !sheetOpen && here && here.id === id;
      return '<a class="hnTab' + (on ? " on" : "") + '" href="' + esc(itemHref(item)) + '" target="_top"' + (on ? ' aria-current="page"' : "") + ">"
        + '<span class="hnTabIcon">' + icon(item.icon) + badgeHtml(badgeCount(item), item.badge) + "</span>"
        + '<span class="hnTabLabel">' + esc(item.short) + "</span></a>";
    }).join("");
    // The Menu tab carries the badge of anything waiting that is not on the bar.
    html += '<button type="button" class="hnTab hnMenuTab' + (sheetOpen ? " on" : "") + '" aria-expanded="' + sheetOpen + '" aria-controls="hnSheet">'
      + '<span class="hnTabIcon">' + icon("grid") + badgeHtml(hiddenBadgeCount()) + "</span>"
      + '<span class="hnTabLabel">Menu</span></button>';
    bar.innerHTML = html;
    updateBarHeight();
  }

  function profileHtml() {
    return '<div class="hnProfile"><div class="hnAvatar" aria-hidden="true">' + esc(String(session.nama || session.agentCode || "?").trim().charAt(0).toUpperCase()) + "</div>"
      + '<div class="hnWho"><b>' + esc(session.nama || session.agentCode) + "</b><span>" + esc(session.agentCode) + " · " + esc(ROLE_LABELS[nav.role] || nav.role) + "</span></div></div>";
  }

  function renderSheet() {
    var sheet = document.getElementById("hnSheet");
    if (!sheet) return;
    var here = currentItem();
    var pinned = barIds();
    var items = visibleItems();
    var html = '<div class="hnSheetHead">' + profileHtml()
      + '<button type="button" class="hnIconBtn" data-hn-close aria-label="Tutup menu">' + icon("close") + "</button></div>";

    if (editing) {
      html += '<div class="hnEditBox"><b>Atur menu bawah</b><span>Ketuk menu untuk memasang atau melepasnya dari bar bawah (maksimal ' + MAX_BAR + ").</span>"
        + (editNote ? '<span class="hnEditNote" role="status">' + esc(editNote) + "</span>" : "")
        + '<div class="hnEditActions"><button type="button" class="hnTextBtn" data-hn-reset>Kembalikan default</button><button type="button" class="hnPrimaryBtn" data-hn-edit>Selesai</button></div></div>';
    }

    GROUPS.forEach(function (group) {
      var inGroup = items.filter(function (item) { return item.group === group[0]; });
      if (!inGroup.length) return;
      html += '<div class="hnGroupTitle">' + esc(group[1]) + '</div><div class="hnGrid">';
      inGroup.forEach(function (item) {
        var isPinned = pinned.indexOf(item.id) >= 0;
        var cls = "hnTile" + (here && here.id === item.id ? " on" : "") + (editing && isPinned ? " pinned" : "") + (editing && !pinnable(item) ? " fixed" : "");
        var mark = editing && pinnable(item) ? '<span class="hnPinMark" aria-hidden="true">' + (isPinned ? icon("tick") : "") + "</span>" : "";
        var label = esc(item.label);
        if (editing) {
          html += '<button type="button" class="' + cls + '" data-hn-pin="' + esc(item.id) + '" aria-pressed="' + isPinned + '"' + (pinnable(item) ? "" : " disabled") + ">"
            + '<span class="hnTileIcon">' + icon(item.icon) + mark + "</span><span>" + label + "</span></button>";
        } else {
          html += '<a class="' + cls + '" href="' + esc(itemHref(item)) + '" target="_top">'
            + '<span class="hnTileIcon">' + icon(item.icon) + badgeHtml(badgeCount(item), item.badge) + "</span><span>" + label + "</span></a>";
        }
      });
      html += "</div>";
    });

    html += '<div class="hnGroupTitle">Akun</div><div class="hnAccount">'
      + '<div class="hnRow"><span class="hnRowIcon">' + icon("textsize") + "</span><span>Ukuran teks</span></div>" + textSizeHtml()
      + themeHtml()
      + cardStyleHtml()
      + contactHtml()
      + (editing ? "" : '<button type="button" class="hnRow hnRowBtn" data-hn-edit><span class="hnRowIcon">' + icon("adjust") + "</span><span>Atur menu bawah</span></button>")
      + '<button type="button" class="hnRow hnRowBtn hnLogout" data-hn-logout><span class="hnRowIcon">' + icon("logout") + "</span><span>Keluar</span></button>"
      + "</div>";
    sheet.innerHTML = html;
  }

  function renderSide() {
    var side = document.getElementById("hnSide");
    if (!side) return;
    var here = currentItem();
    var items = visibleItems();
    var html = profileHtml();
    GROUPS.forEach(function (group) {
      var inGroup = items.filter(function (item) { return item.group === group[0]; });
      if (!inGroup.length) return;
      html += '<div class="hnSideGroup">' + esc(group[1]) + "</div>";
      inGroup.forEach(function (item) {
        var on = here && here.id === item.id;
        html += '<a class="hnSideLink' + (on ? " on" : "") + '" href="' + esc(itemHref(item)) + '" target="_top"' + (on ? ' aria-current="page"' : "") + ">"
          + icon(item.icon) + "<span>" + esc(item.label) + "</span>" + badgeHtml(badgeCount(item), item.badge) + "</a>";
      });
    });
    html += '<div class="hnSideFoot"><div class="hnSideGroup">Ukuran teks</div>' + textSizeHtml()
      + themeHtml()
      + cardStyleHtml()
      + contactHtml()
      + '<button type="button" class="hnRow hnRowBtn hnLogout" data-hn-logout><span class="hnRowIcon">' + icon("logout") + "</span><span>Keluar</span></button></div>";
    side.innerHTML = html;
  }

  // During the Wednesday meeting, a banner points to Absen on every page.
  function renderAbsenBanner() {
    var banner = document.getElementById("hnAbsen");
    var show = hasPage("/absen") && meetingOpen() && currentPath() !== "/absen";
    if (!show) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement("a");
      banner.id = "hnAbsen";
      banner.href = "/absen";
      banner.target = "_top";
      insertAfterHeader(banner);
    }
    banner.innerHTML = icon("pin") + "<span>Meeting sedang berlangsung. <b>Absen sekarang</b></span>";
  }

  // Review Form and Review Revisi share one menu item; a switch on both
  // pages moves between them.
  function renderReviewSwitch() {
    var path = currentPath();
    var onReview = path === "/form-listing-review" || path === "/revisi-review";
    var box = document.getElementById("hnReviewSwitch");
    if (!onReview || !hasPage("/form-listing-review") || !hasPage("/revisi-review")) {
      if (box) box.remove();
      return;
    }
    if (!box) {
      box = document.createElement("nav");
      box.id = "hnReviewSwitch";
      box.setAttribute("aria-label", "Jenis review");
      insertAfterHeader(box);
    }
    var c = counts();
    box.innerHTML = [["/form-listing-review", "Review Form", c.forms], ["/revisi-review", "Review Revisi", c.revisions]].map(function (tab) {
      var on = path === tab[0];
      return '<a href="' + tab[0] + '" target="_top" class="' + (on ? "on" : "") + '"' + (on ? ' aria-current="page"' : "") + ">" + tab[1] + badgeHtml(Number(tab[2]) || 0, "review") + "</a>";
    }).join("");
  }

  function renderTitle() {
    var header = document.querySelector(".siteNav");
    if (!header) return;
    var title = header.querySelector(".hnTitle");
    if (!title) {
      title = document.createElement("span");
      title.className = "hnTitle";
      header.insertBefore(title, header.firstChild);
    }
    var item = currentItem();
    title.textContent = PAGE_TITLES[currentPath()] || (item ? item.label : document.title || "HEPI");
  }

  function renderAll() {
    if (!built) return;
    keepContactFocus(function () {
      renderTitle();
      renderBar();
      renderSheet();
      renderSide();
      renderAbsenBanner();
      renderReviewSwitch();
    });
  }

  function insertAfterHeader(el) {
    var header = document.querySelector(".siteNav");
    var anchor = document.getElementById("hnReviewSwitch") || document.getElementById("hnAbsen");
    if (anchor && anchor !== el && anchor.parentNode) {
      anchor.parentNode.insertBefore(el, anchor.nextSibling);
    } else if (header && header.parentNode) {
      header.parentNode.insertBefore(el, header.nextSibling);
    } else {
      document.body.insertBefore(el, document.body.firstChild);
    }
  }

  function updateBarHeight() {
    var bar = document.getElementById("hnBar");
    var height = bar && bar.offsetHeight ? bar.offsetHeight : 0;
    document.documentElement.style.setProperty("--hnBarH", height + "px");
  }

  // ---------- Menu sheet ----------

  function openSheet() {
    sheetOpen = true;
    document.documentElement.classList.add("hnSheetOpen");
    var sheet = document.getElementById("hnSheet");
    sheet.hidden = false;
    renderBar();
    renderSheet();
    var first = sheet.querySelector("[data-hn-close]");
    if (first) first.focus();
  }

  function closeSheet() {
    if (!sheetOpen) return;
    sheetOpen = false;
    editing = false;
    editNote = "";
    document.documentElement.classList.remove("hnSheetOpen");
    var sheet = document.getElementById("hnSheet");
    sheet.hidden = true;
    renderBar();
    renderSheet();
    var tab = document.querySelector("#hnBar .hnMenuTab");
    if (tab) tab.focus();
  }

  function onClick(event) {
    var target = event.target.closest ? event.target : null;
    if (!target) return;
    var el;
    if ((el = target.closest("#hnBar .hnMenuTab"))) {
      if (sheetOpen) closeSheet(); else openSheet();
      return;
    }
    if ((el = target.closest("[data-hn-close]"))) { closeSheet(); return; }
    if ((el = target.closest("[data-hn-size]"))) { setTextSize(el.getAttribute("data-hn-size")); return; }
    if ((el = target.closest("[data-hn-theme]"))) {
      if (window.hepiTheme) window.hepiTheme.set(el.getAttribute("data-hn-theme"));
      renderAll();
      return;
    }
    if ((el = target.closest("[data-hn-cards]"))) { setCardStyle(el.getAttribute("data-hn-cards")); return; }
    if ((el = target.closest("[data-hn-cardbtns]"))) { editCardButtons(); return; }
    if ((el = target.closest("[data-hn-contact]"))) {
      storageSet(CONTACT_KEY, contactOn() ? null : "on");
      renderAll();
      return;
    }
    if ((el = target.closest("[data-hn-contact-edit]"))) {
      contactEditing = true;
      contactDraft = contactTemplate();
      contactNote = "";
      renderAll();
      var box = document.querySelector((el.closest("#hnSide") ? "#hnSide" : "#hnSheet") + " [data-hn-contact-text]");
      if (box) box.focus();
      return;
    }
    if ((el = target.closest("[data-hn-contact-cancel]"))) {
      contactEditing = false;
      contactNote = "";
      renderAll();
      return;
    }
    if ((el = target.closest("[data-hn-contact-default]"))) {
      contactDraft = DEFAULT_CONTACT;
      contactNote = "";
      renderAll();
      return;
    }
    if ((el = target.closest("[data-hn-contact-save]"))) {
      saveContact();
      return;
    }
    if ((el = target.closest("[data-hn-logout]"))) {
      if (window.hepiAuth) window.hepiAuth.logout();
      return;
    }
    if ((el = target.closest("[data-hn-edit]"))) {
      editing = !editing;
      editNote = "";
      renderSheet();
      return;
    }
    if ((el = target.closest("[data-hn-reset]"))) {
      storageSet(barKey(), null);
      editNote = "";
      renderAll();
      return;
    }
    if ((el = target.closest("[data-hn-pin]"))) {
      togglePin(el.getAttribute("data-hn-pin"));
    }
  }

  // ---------- styles ----------

  var CSS = [
    // Hide the old top links, logout and text-size bar; keep the bell.
    "html.hnOn .siteNav .appNav, html.hnOn .siteNav .headerLogout, html.hnOn .textSizeBar { display: none !important; }",
    "html.hnOn .siteNav { flex-wrap: nowrap; gap: 10px; padding: 10px 14px; }",
    "html.hnOn.hnNoAbsen .locationPermissionBtn { display: none !important; }",
    // Cari Listing does not load styles-v2.css, and the phone-size button
    // rules elsewhere outrank the bell's own; keep 📍 and 🔔 as small icons.
    "html.hnOn #notificationCenter .notificationQuickActions { display: flex; align-items: center; gap: 2px; }",
    "html.hnOn #notificationCenter .locationPermissionBtn, html.hnOn #notificationCenter .notificationBell { position: relative; width: auto !important; min-width: 44px !important; min-height: 44px !important; padding: 4px 8px !important; margin: 0 !important; font-size: 20px !important; line-height: 1 !important; background: transparent !important; border: 0 !important; border-radius: 10px !important; box-shadow: none !important; transform: none !important; color: inherit !important; }",
    ".hnTitle { font-size: 18px; font-weight: 800; color: #183b59; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    "html.hnOn body { padding-bottom: calc(var(--hnBarH, 64px) + 12px) !important; }",
    "html.hnSheetOpen, html.hnSheetOpen body { overflow: hidden !important; }",

    // Bottom bar
    "#hnBar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 960; display: flex; background: #fff; border-top: 1px solid #dfe5ec; padding: 4px 2px calc(4px + env(safe-area-inset-bottom)); }",
    "#hnBar .hnTab { flex: 1 1 0; min-width: 0; display: flex !important; flex-direction: column; align-items: center; justify-content: center; gap: 2px; min-height: 52px; padding: 4px 2px !important; margin: 0 !important; width: auto !important; background: transparent !important; border: 0 !important; border-radius: 10px !important; box-shadow: none !important; transform: none !important; color: #5b6b7c !important; font: inherit; font-size: 11px !important; font-weight: 700 !important; line-height: 1.15 !important; text-decoration: none; cursor: pointer; }",
    "#hnBar .hnTab.on { color: #1565c0 !important; }",
    "#hnBar .hnTab.on .hnTabIcon { background: #e3eefb; }",
    "#hnBar .hnTabIcon { position: relative; display: flex; align-items: center; justify-content: center; width: 52px; height: 30px; border-radius: 15px; }",
    "#hnBar svg { width: 24px; height: 24px; }",
    "#hnBar .hnTabLabel { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    "#hnBar .hnBadge { top: -2px; right: 4px; }",

    // Badge
    ".hnBadge { position: absolute; display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: #c62828; color: #fff; font-size: 11px; font-weight: 900; line-height: 1; box-sizing: border-box; }",

    // Menu sheet
    "#hnSheet { position: fixed; left: 0; right: 0; top: 0; bottom: var(--hnBarH, 64px); z-index: 955; overflow-y: auto; -webkit-overflow-scrolling: touch; background: #f4f6f9; padding: 14px 16px 24px; box-sizing: border-box; }",
    "#hnSheet[hidden] { display: none !important; }",
    ".hnSheetHead { display: flex; align-items: center; justify-content: space-between; gap: 12px; }",
    ".hnProfile { display: flex; align-items: center; gap: 12px; min-width: 0; }",
    ".hnAvatar { flex: 0 0 auto; width: 44px; height: 44px; border-radius: 50%; background: #e3eefb; color: #1565c0; display: flex; align-items: center; justify-content: center; font-size: 18px; font-weight: 800; }",
    ".hnWho { display: flex; flex-direction: column; min-width: 0; }",
    ".hnWho b { font-size: 17px; color: #183b59; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    ".hnWho span { font-size: 13px; color: #5b6b7c; }",
    ".hnGroupTitle { margin: 20px 0 10px; font-size: 13px; font-weight: 800; color: #5b6b7c; }",
    ".hnGrid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px 6px; }",
    "#hnSheet .hnTile { position: relative; display: flex !important; flex-direction: column; align-items: center; gap: 6px; padding: 0 !important; margin: 0 !important; width: auto !important; min-height: 0 !important; background: transparent !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; transform: none !important; color: #263238 !important; font: inherit; font-size: 12px !important; font-weight: 700 !important; line-height: 1.2 !important; text-align: center; text-decoration: none; cursor: pointer; }",
    "#hnSheet .hnTile.on { color: #1565c0 !important; }",
    ".hnTileIcon { position: relative; display: flex; align-items: center; justify-content: center; width: 54px; height: 54px; border-radius: 16px; background: #fff; border: 1px solid #e1e7ee; color: #1565c0; box-sizing: border-box; }",
    ".hnTile.on .hnTileIcon { background: #e3eefb; border-color: #9cc0ea; }",
    ".hnTileIcon svg { width: 26px; height: 26px; }",
    ".hnTileIcon .hnBadge { top: -6px; right: -6px; }",
    ".hnTile.fixed { opacity: .45; }",
    ".hnPinMark { position: absolute; top: -6px; right: -6px; width: 20px; height: 20px; border-radius: 50%; border: 2px solid #9aa8b6; background: #fff; display: flex; align-items: center; justify-content: center; box-sizing: border-box; }",
    ".hnTile.pinned .hnPinMark { background: #1565c0; border-color: #1565c0; color: #fff; }",
    ".hnPinMark svg { width: 13px; height: 13px; stroke-width: 3; }",
    ".hnEditBox { margin-top: 14px; padding: 12px; border-radius: 12px; background: #e8f1fc; border: 1px solid #c4dbf3; display: flex; flex-direction: column; gap: 6px; font-size: 14px; color: #183b59; }",
    ".hnEditNote { color: #b71c1c; font-weight: 700; }",
    ".hnEditActions { display: flex; flex-wrap: wrap; gap: 6px 10px; justify-content: flex-end; margin-top: 4px; }",
    ".hnAccount { display: flex; flex-direction: column; gap: 4px; background: #fff; border: 1px solid #e1e7ee; border-radius: 14px; padding: 8px; }",

    // Shared controls in the sheet and the sidebar
    "#hnSheet .hnRow, #hnSide .hnRow { display: flex !important; align-items: center; gap: 12px; width: 100% !important; min-height: 44px !important; padding: 8px 10px !important; margin: 0 !important; background: transparent !important; border: 0 !important; border-radius: 10px !important; box-shadow: none !important; transform: none !important; color: #263238 !important; font: inherit; font-size: 15px !important; font-weight: 700 !important; line-height: 1.2 !important; text-align: left; cursor: default; box-sizing: border-box; }",
    "#hnSheet .hnRowBtn, #hnSide .hnRowBtn { cursor: pointer; }",
    "#hnSheet .hnRowBtn:hover, #hnSide .hnRowBtn:hover { background: #f1f5f9 !important; }",
    "#hnSheet .hnLogout, #hnSide .hnLogout { color: #c62828 !important; }",
    ".hnRowIcon { display: flex; color: inherit; }",
    ".hnRowText { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }",
    ".hnRowText small { font-size: 12px; font-weight: 600; color: #5b6b7c; line-height: 1.3; }",
    ".hnSwitch { flex: 0 0 auto; position: relative; width: 46px; height: 28px; border-radius: 14px; background: #c3ccd6; transition: background .15s; }",
    ".hnSwitch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: transform .15s; }",
    "[aria-checked='true'] > .hnSwitch { background: #1565c0; }",
    "[aria-checked='true'] > .hnSwitch::after { transform: translateX(18px); }",
    "#hnSheet .hnSwitchRow, #hnSide .hnSwitchRow { cursor: pointer; }",
    "html[data-text-size='large'] .hnRowText small { font-size: 14px; }",
    "html[data-text-size='xlarge'] .hnRowText small { font-size: 16px; }",
    ".hnRowIcon svg { width: 22px; height: 22px; }",
    ".hnSizes { display: flex; gap: 6px; padding: 0 4px 6px; }",
    "#hnSheet .hnSizeBtn, #hnSide .hnSizeBtn { flex: 1 1 0; width: auto !important; min-height: 40px !important; padding: 6px 4px !important; margin: 0 !important; background: #fff !important; color: #1565c0 !important; border: 2px solid #1565c0 !important; border-radius: 10px !important; box-shadow: none !important; transform: none !important; font: inherit; font-size: 13px !important; font-weight: 800 !important; line-height: 1.1 !important; cursor: pointer; }",
    "#hnSheet .hnSizeBtn.on, #hnSide .hnSizeBtn.on { background: #1565c0 !important; color: #fff !important; }",
    "#hnSheet .hnIconBtn { display: flex !important; align-items: center; justify-content: center; width: 44px !important; height: 44px; min-height: 44px !important; padding: 0 !important; margin: 0 !important; background: #fff !important; color: #37474f !important; border: 1px solid #dfe5ec !important; border-radius: 50% !important; box-shadow: none !important; transform: none !important; cursor: pointer; }",
    "#hnSheet .hnIconBtn svg { width: 22px; height: 22px; }",
    ".hnContactBox { display: flex; flex-direction: column; gap: 6px; margin: 2px 4px 8px; padding: 10px; border-radius: 12px; background: #f5f8fc; border: 1px solid #dfe5ec; font-size: 13px; color: #37474f; }",
    ".hnContactLabel { font-weight: 800; color: #183b59; font-size: 13px; }",
    "#hnSheet .hnContactText, #hnSide .hnContactText { width: 100% !important; box-sizing: border-box; min-height: 92px; margin: 0 !important; padding: 8px 10px !important; font: inherit; font-size: 15px !important; line-height: 1.35; border: 1px solid #b0bec5 !important; border-radius: 10px !important; background: #fff !important; color: #263238 !important; resize: vertical; text-indent: 0 !important; animation: none !important; }",
    ".hnContactHint { color: #5b6b7c; font-size: 12px; line-height: 1.35; }",
    ".hnContactPreview { white-space: pre-wrap; overflow-wrap: anywhere; background: #fff; border: 1px dashed #b0bec5; border-radius: 10px; padding: 8px 10px; font-size: 14px; color: #263238; min-height: 1.2em; }",
    "#hnSheet .hnSubRow, #hnSide .hnSubRow { min-height: 40px !important; padding-left: 44px !important; font-size: 14px !important; color: #1565c0 !important; }",
    "#hnSheet .hnSubRow .hnRowIcon svg, #hnSide .hnSubRow .hnRowIcon svg { width: 18px; height: 18px; }",
    "#hnSide .hnTextBtn, #hnSide .hnPrimaryBtn { width: auto !important; min-height: 36px !important; padding: 6px 10px !important; margin: 0 !important; border: 0 !important; border-radius: 10px !important; box-shadow: none !important; transform: none !important; font: inherit; font-size: 13px !important; font-weight: 800 !important; cursor: pointer; }",
    "#hnSide .hnTextBtn { background: transparent !important; color: #1565c0 !important; }",
    "#hnSide .hnPrimaryBtn { background: #1565c0 !important; color: #fff !important; }",
    "#hnSheet .hnTextBtn { width: auto !important; min-height: 40px !important; padding: 6px 10px !important; margin: 0 !important; background: transparent !important; color: #1565c0 !important; border: 0 !important; border-radius: 10px !important; box-shadow: none !important; transform: none !important; font: inherit; font-size: 14px !important; font-weight: 700 !important; cursor: pointer; }",
    "#hnSheet .hnPrimaryBtn { width: auto !important; min-height: 40px !important; padding: 6px 16px !important; margin: 0 !important; background: #1565c0 !important; color: #fff !important; border: 0 !important; border-radius: 10px !important; box-shadow: none !important; transform: none !important; font: inherit; font-size: 14px !important; font-weight: 800 !important; cursor: pointer; }",

    // Absen banner and the Review switch
    "#hnAbsen { display: flex; align-items: center; gap: 10px; margin: 10px 12px 0; padding: 12px 14px; border-radius: 12px; background: #fff4d6; border: 1px solid #f0c75e; color: #6b4a00; font-size: 15px; text-decoration: none; }",
    "#hnAbsen svg { flex: 0 0 auto; width: 22px; height: 22px; }",
    "#hnReviewSwitch { display: flex; gap: 6px; margin: 10px 12px 0; padding: 4px; border-radius: 12px; background: #e4eaf1; }",
    "#hnReviewSwitch a { position: relative; flex: 1 1 0; display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 40px; border-radius: 9px; color: #37474f; font-size: 15px; font-weight: 800; text-decoration: none; }",
    "#hnReviewSwitch a.on { background: #fff; color: #1565c0; box-shadow: 0 1px 3px rgba(0,0,0,.12); }",
    "#hnReviewSwitch .hnBadge { position: static; }",

    // Sidebar (computers)
    "#hnSide { display: none; }",
    "@media (min-width: " + SIDEBAR_MIN_WIDTH + "px) {",
    "  #hnBar, #hnSheet { display: none !important; }",
    "  html.hnOn body { padding-bottom: 0 !important; padding-left: 240px !important; }",
    "  #hnSide { display: flex; flex-direction: column; gap: 2px; position: fixed; top: 0; bottom: 0; left: 0; width: 240px; z-index: 900; overflow-y: auto; background: #fff; border-right: 1px solid #e1e7ee; padding: 16px 12px; box-sizing: border-box; }",
    "  #hnSide .hnProfile { padding: 0 6px 8px; }",
    "  .hnSideGroup { margin: 14px 8px 4px; font-size: 12px; font-weight: 800; color: #5b6b7c; }",
    "  .hnSideLink { position: relative; display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 6px 10px; border-radius: 10px; color: #263238; font-size: 15px; font-weight: 700; text-decoration: none; }",
    "  .hnSideLink:hover { background: #f1f5f9; }",
    "  .hnSideLink.on { background: #e3eefb; color: #1565c0; }",
    "  .hnSideLink svg { flex: 0 0 auto; width: 22px; height: 22px; color: #1565c0; }",
    "  .hnSideLink span { flex: 1 1 auto; min-width: 0; }",
    "  .hnSideLink .hnBadge { position: static; flex: 0 0 auto; min-width: 20px; }",
    "  .hnSideFoot { margin-top: auto; padding-top: 12px; border-top: 1px solid #edf1f5; }",
    "}",

    // Larger text sizes
    "html[data-text-size='large'] #hnBar .hnTab { font-size: 13px !important; }",
    "html[data-text-size='xlarge'] #hnBar .hnTab { font-size: 14px !important; }",
    "html[data-text-size='large'] #hnSheet .hnTile { font-size: 14px !important; }",
    "html[data-text-size='xlarge'] #hnSheet .hnTile { font-size: 16px !important; }",
    "html[data-text-size='xlarge'] .hnGrid { grid-template-columns: repeat(3, minmax(0, 1fr)); }",
    "html[data-text-size='large'] .hnTitle, html[data-text-size='large'] .hnWho b { font-size: 20px; }",
    "html[data-text-size='xlarge'] .hnTitle, html[data-text-size='xlarge'] .hnWho b { font-size: 22px; }",
    "html[data-text-size='large'] #hnSheet .hnRow, html[data-text-size='large'] #hnSide .hnRow, html[data-text-size='large'] .hnSideLink { font-size: 17px !important; }",
    "html[data-text-size='xlarge'] #hnSheet .hnRow, html[data-text-size='xlarge'] #hnSide .hnRow, html[data-text-size='xlarge'] .hnSideLink { font-size: 19px !important; }",
    "html[data-text-size='large'] .hnGroupTitle, html[data-text-size='large'] .hnSideGroup { font-size: 15px; }",
    "html[data-text-size='xlarge'] .hnGroupTitle, html[data-text-size='xlarge'] .hnSideGroup { font-size: 17px; }",
    "html[data-text-size='large'] #hnAbsen, html[data-text-size='large'] #hnReviewSwitch a { font-size: 17px; }",
    "html[data-text-size='xlarge'] #hnAbsen, html[data-text-size='xlarge'] #hnReviewSwitch a { font-size: 19px; }"
  ].join("\n");

  function addStyle() {
    if (document.getElementById("hnStyle")) return;
    var style = document.createElement("style");
    style.id = "hnStyle";
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  // ---------- start ----------

  function build() {
    if (built) return;
    built = true;
    document.documentElement.classList.toggle("hnNoAbsen", !hasPage("/absen"));

    var bar = document.createElement("nav");
    bar.id = "hnBar";
    bar.setAttribute("aria-label", "Menu utama");
    var sheet = document.createElement("div");
    sheet.id = "hnSheet";
    sheet.hidden = true;
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", "Menu");
    var side = document.createElement("nav");
    side.id = "hnSide";
    side.setAttribute("aria-label", "Menu");
    document.body.appendChild(side);
    document.body.appendChild(sheet);
    document.body.appendChild(bar);

    document.addEventListener("click", onClick);
    document.addEventListener("input", onInput);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && sheetOpen) closeSheet();
    });
    window.addEventListener("resize", updateBarHeight);
    window.addEventListener("hepi:navstate", renderAll);
    renderAll();
    cardStyleChanged();
  }

  function stop() {
    storageSet(MODE_KEY, null);
    document.documentElement.classList.remove("hnOn", "hnNoAbsen");
    // Dark mode is switched in this menu only; without it, go back to light.
    if (window.hepiTheme && window.hepiTheme.get() !== "light") window.hepiTheme.set("light");
    cardStyleChanged();
  }

  // Cari Listing adds this to narratives it copies, shares and shows.
  // contactText: the same text whether or not it is added to narratives.
  window.hepiNav = { contactFooter: contactFooter, contactText: function () { return session ? fillContact(contactTemplate()) : ""; } };
  window.hepiCardStyle = { get: cardStyle };

  // Remembered from the last visit so the old links do not flash before
  // /api/me answers. Corrected below if the account no longer uses it.
  if (storageGet(MODE_KEY) === "new") {
    addStyle();
    document.documentElement.classList.add("hnOn");
  }

  function start() {
    if (!window.hepiAuth) return;
    window.hepiAuth.onReady(function (s) {
      session = s || {};
      nav = session.loggedIn ? session.nav : null;
      if (!nav || nav.mode !== "new") {
        stop();
        return;
      }
      storageSet(MODE_KEY, "new");
      addStyle();
      document.documentElement.classList.add("hnOn");
      if (document.body) build();
      else document.addEventListener("DOMContentLoaded", build);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
