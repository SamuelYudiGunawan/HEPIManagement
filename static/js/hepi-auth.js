(function () {
  "use strict";

  var session = { loggedIn: false };
  var isReady = false;
  var readyCallbacks = [];
  var sessionCheckFailed = false;
  var loginRedirectStarted = false;
  var attendanceNavVisible = false;
  var attendanceNavCheckStarted = false;
  // Waiting Review Form / Review Revisi requests, for editors.
  var queueCounts = null;
  var queueCountsStarted = false;
  // Menu badges of Pengingat and Pengumuman, plus the "Penting"
  // announcement still to be shown as a pop-up.
  var menuInfo = null;
  var lastRefreshAt = 0;

  function currentReturnTo() {
    return window.location.pathname + window.location.search + window.location.hash;
  }

  function hasSsoError() {
    try {
      return new URLSearchParams(window.location.search).has("ssoError");
    } catch (e) {
      return false;
    }
  }

  function notifyReady() {
    isReady = true;
    renderNavbar();
    // The server protects every application page, but an old PWA/service
    // worker can still display a cached HTML shell. In that case the page
    // must recover by starting Google login itself instead of leaving the
    // agent on a login modal forever. Do not redirect when /api/me itself
    // failed — that is a network problem, not proof that the session is gone.
    if (!session.loggedIn && !sessionCheckFailed && !hasSsoError() && !loginRedirectStarted) {
      loginRedirectStarted = true;
      window.top.location.href = "/auth/google?returnTo=" + encodeURIComponent(currentReturnTo());
      return;
    }
    var callbacks = readyCallbacks;
    readyCallbacks = [];
    callbacks.forEach(function (cb) { cb(session); });
  }

  // Status admin, or a super code (SUPER_CODES) while the new menu is
  // switched on. The server decides; the status check covers older servers.
  function isAdminStatus() {
    return session.adminPowers === true || String(session.status || "").toLowerCase().trim() === "admin";
  }

  // Admins and the agents in CLOSING_AGENT_CODES (the server decides).
  function canInputClosing() {
    return session.canInputClosing === true || isAdminStatus();
  }

  // A feature this account has (FEATURE_... on the server).
  function hasFeature(name) {
    return !!(session.features && session.features[name] === true);
  }

  // What a listing marked "sold" is called: a Sewa listing is rented out
  // (FEATURE_TERSEWA), anything else is SOLD.
  function soldWord(item) {
    var sewa = String((item && item.kategori) || "").trim().toLowerCase() === "sewa";
    return sewa && hasFeature("tersewa") ? "TERSEWA" : "SOLD";
  }

  function isListingEditor() {
    var status = String(session.status || "").toLowerCase().trim();
    return session.listingEditor === true || status === "admin" || status === "adminkantor";
  }

  // The new role menu (hepi-nav.js) is on for this account.
  function usesNewNav() {
    return !!(session.nav && session.nav.mode === "new");
  }

  function navAllows(page) {
    return !usesNewNav() || (session.nav.pages || []).indexOf(page) >= 0;
  }

  // session.meeting: the schedule from Pengaturan.
  function isMeetingWindowOnDevice() {
    try {
      var meeting = session.meeting;
      var minutes = function (time) { return Number(time.slice(0, 2)) * 60 + Number(time.slice(3)); };
      var parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Jakarta",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      }).formatToParts(new Date());
      var values = {};
      parts.forEach(function (part) { values[part.type] = part.value; });
      var minuteOfDay = Number(values.hour) * 60 + Number(values.minute);
      return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(values.weekday) === meeting.hari
        && minuteOfDay >= minutes(meeting.mulai) && minuteOfDay <= minutes(meeting.selesai);
    } catch (e) {
      return false;
    }
  }

  function renderNavbarLinks() {
    var nav = document.querySelector(".appNav");
    if (!nav) return;

    var admin = isListingEditor();
    var current = window.location.pathname.replace(/\/$/, "") || "/";
    // Leads, Kebutuhan Buyer, Jadwal, Pemilik, Log Harian and the other
    // newer pages follow their own feature switches.
    var features = session.features || {};
    var links = [
      ["/", "Cari Listing", false],
      ["/pengingat", "Pengingat", false, features.pengingat === true],
      ["/pengumuman", "Pengumuman", false, features.pengumuman === true],
      ["/peta", "Peta", false, features.peta === true],
      ["/favorit", "Favorit", false, features.favorit === true],
      ["/leads", "Leads", false, features.leads === true],
      ["/kebutuhan", "Kebutuhan Buyer", false, features.buyer === true],
      ["/jadwal", "Jadwal Survey", false, features.survey === true],
      ["/pemilik", "Pemilik", false, features.pemilik === true],
      ["/kalkulator", "Kalkulator KPR", false, features.kalkulator === true],
      ["/target", "Target", false, features.target === true],
      ["/coach", "Coach AI", false, features.coach === true],
      ["/activity", "Aktivitas", false, !(features.adminLog === true && session.status === "adminkantor")],
      ["/log-harian", "Log Harian", false, features.adminLog === true],
      ["/scores", "Skor", false],
      ["/absen", "Absen", false, attendanceNavVisible],
      ["/history", "History", false],
      // Admins and the agents in CLOSING_AGENT_CODES (default HPHER).
      ["/closing", "Closing", false, canInputClosing()],
      ["/inputlisting", "Input Listing", true],
      ["/form-listing", "Tambah Listing", false],
      ["/form-listing-review", "Review Form", true],
      ["/revisi-listing", "Revisi", false],
      ["/revisi-review", "Review Revisi", true],
      ["/import-monitor", "Monitor Import", true],
      ["/dashboard", "Dashboard", false, features.dashboard === true],
      ["/koreksi", "Koreksi", false, features.koreksi === true],
      ["/pengaturan", "Pengaturan", false, features.pengaturan === true],
      ["/kelola-agen", "Kelola Agen", false, session.canManageAgents === true],
      ["/saran", "Saran", false, features.saran === true]
    ];

    var counts = queueCounts || {};
    var info = menuInfo || {};
    var countFor = {
      "/form-listing-review": counts.forms, "/revisi-review": counts.revisions,
      "/pengingat": info.pengingat, "/pengumuman": info.pengumuman
    };
    var countTitle = { "/pengingat": "pengingat", "/pengumuman": "belum dibaca" };

    nav.innerHTML = links
      .filter(function (link) { return (!link[2] || admin) && (link[3] !== false); })
      .map(function (link) {
        var active = current === link[0] ? " active" : "";
        var count = Number(countFor[link[0]]) || 0;
        var badge = count > 0
          ? ' <span class="navCount" title="' + count + ' ' + (countTitle[link[0]] || "menunggu review") + '">' + (count > 99 ? "99+" : count) + '</span>'
          : "";
        return '<a class="appNavLink' + active + '" href="' + link[0] + '" target="_top">' + link[1] + badge + '</a>';
      })
      .join("");
    notifyNavState();
  }

  // hepi-nav.js redraws its badges and the Absen banner on this event.
  function notifyNavState() {
    try {
      window.dispatchEvent(new CustomEvent("hepi:navstate"));
    } catch (e) {}
  }

  function loadQueueCounts() {
    if (!session.loggedIn || !isListingEditor() || typeof window.hepiApi !== "function") return;
    window.hepiApi("/api/review/counts").then(function (counts) {
      queueCounts = counts || null;
      renderNavbarLinks();
    }).catch(function () {});
  }

  // One small request for both badges and the pop-up. Pages that change
  // what is waiting (Pengingat, Pengumuman) call it again.
  function loadMenuInfo() {
    var features = session.features || {};
    if (!session.loggedIn || typeof window.hepiApi !== "function") return;
    if (features.pengingat !== true && features.pengumuman !== true) return;
    window.hepiApi("/api/me/badges").then(function (info) {
      menuInfo = info || null;
      renderNavbarLinks();
    }).catch(function () {});
  }

  // Coming back to the app (switching tabs, reopening the home-screen app)
  // refreshes the notification badge, the review counts and the menu
  // badges, at most once a minute.
  function refreshOnReturn() {
    if (document.visibilityState !== "visible" || !session.loggedIn) return;
    if (Date.now() - lastRefreshAt < 60000) return;
    lastRefreshAt = Date.now();
    loadNotifications();
    loadQueueCounts();
    loadMenuInfo();
  }
  document.addEventListener("visibilitychange", refreshOnReturn);

  function maybeShowAttendanceNav() {
    if (!session.loggedIn || attendanceNavCheckStarted || typeof window.hepiApi !== "function") return;
    // Roles without Absen in the new menu never see it, so skip the location check.
    if (!navAllows("/absen")) return;
    attendanceNavCheckStarted = true;
    if (!isMeetingWindowOnDevice()) return;
    window.hepiApi("/api/attendance/status").then(function (status) {
      if (!status || !status.eligible || !navigator.geolocation) return false;
      return new Promise(function (resolve) {
        navigator.geolocation.getCurrentPosition(function (position) {
          var office = status.office || {};
          var latitude = Number(position.coords.latitude);
          var longitude = Number(position.coords.longitude);
          var officeLatitude = Number(office.latitude);
          var officeLongitude = Number(office.longitude);
          if (![latitude, longitude, officeLatitude, officeLongitude].every(Number.isFinite)) {
            resolve(false);
            return;
          }
          var radians = function (degrees) { return degrees * Math.PI / 180; };
          var dLat = radians(officeLatitude - latitude);
          var dLon = radians(officeLongitude - longitude);
          var h = Math.sin(dLat / 2) * Math.sin(dLat / 2)
            + Math.cos(radians(latitude)) * Math.cos(radians(officeLatitude))
            * Math.sin(dLon / 2) * Math.sin(dLon / 2);
          var distance = 2 * 6371000 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
          resolve(distance <= Number(office.radiusMeters));
        }, function () { resolve(false); }, {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 12000
        });
      });
    }).catch(function () {
      return false;
    }).then(function (visible) {
      attendanceNavVisible = !!visible;
      renderNavbarLinks();
    });
  }

  function renderNavbar() {
    renderNavbarLinks();
    maybeShowAttendanceNav();
    if (!queueCountsStarted && session.loggedIn) {
      queueCountsStarted = true;
      lastRefreshAt = Date.now();
      loadQueueCounts();
      loadMenuInfo();
    }
    var nav = document.querySelector(".appNav");
    if (!nav) return;
    renderNotificationCenter();
  }

  function notificationEscape(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function renderNotificationCenter() {
    if (!session.loggedIn) return;
    var logout = document.querySelector(".headerLogout");
    if (!logout || document.getElementById("notificationCenter")) return;
    var wrap = document.createElement("div");
    wrap.id = "notificationCenter";
    wrap.className = "notificationCenter";
    wrap.innerHTML = '<div class="notificationQuickActions"><button type="button" class="locationPermissionBtn" aria-label="Izinkan lokasi untuk absensi" title="Izinkan lokasi untuk absensi">📍</button><button type="button" class="notificationBell" aria-label="Notifikasi" title="Notifikasi">🔔<span class="notificationBadge" style="display:none"></span></button></div><div class="locationPermissionStatus" role="status" aria-live="polite"></div>'
      + '<div class="notificationPanel" style="display:none"><div class="notificationPanelHead"><b>Notifikasi</b><span><button type="button" class="notificationEnable" title="Daftar ulang push notification">Aktifkan ulang</button> <button type="button" class="notificationClearAll">Hapus semua</button></span></div><div class="notificationPushStatus"><span class="notificationPushSummary">Memeriksa status push...</span><button type="button" class="notificationPushRefresh">Refresh</button><button type="button" class="notificationPushTest">Test</button></div><div class="notificationItems"></div></div>';
    logout.parentNode.insertBefore(wrap, logout);
    wrap.querySelector(".locationPermissionBtn").addEventListener("click", function () {
      requestAttendanceLocation(wrap);
    });
    wrap.querySelector(".notificationBell").addEventListener("click", function (event) {
      event.stopPropagation();
      var panel = wrap.querySelector(".notificationPanel");
      panel.style.display = panel.style.display === "none" ? "block" : "none";
      if (panel.style.display === "block") {
        loadNotifications();
        loadPushStatus();
      }
    });
    wrap.querySelector(".notificationClearAll").addEventListener("click", function () {
      hepiApi("/api/notifications/clear", { body: { all: true } }).then(loadNotifications);
    });
    wrap.querySelector(".notificationEnable").addEventListener("click", function () {
      if (typeof window.resetPushNotifications !== "function") return;
      window.resetPushNotifications().then(function () {
        alert("Notifikasi berhasil didaftarkan ulang di perangkat ini.");
      }).catch(function (error) {
        alert((error && error.message) || "Notifikasi belum berhasil diaktifkan.");
      });
    });
    wrap.querySelector(".notificationPushRefresh").addEventListener("click", loadPushStatus);
    wrap.querySelector(".notificationPushTest").addEventListener("click", function () {
      if (typeof window.testLocalNotification !== "function") return;
      window.testLocalNotification().catch(function (error) {
        alert((error && error.message) || "Test notification gagal.");
      });
    });
    wrap.querySelector(".notificationItems").addEventListener("click", function (event) {
      // Opening a notification also clears it, so the badge only counts
      // what has not been looked at. keepalive lets the request finish
      // while the page changes.
      var opened = event.target.closest(".notificationItem a");
      if (opened) {
        var item = opened.closest(".notificationItem");
        var idButton = item && item.querySelector("[data-notification-clear]");
        if (idButton && typeof fetch === "function") {
          try {
            fetch("/api/notifications/clear", {
              method: "POST",
              credentials: "same-origin",
              keepalive: true,
              headers: { "Content-Type": "application/json", "Accept": "application/json" },
              body: JSON.stringify({ id: idButton.getAttribute("data-notification-clear") })
            }).catch(function () {});
          } catch (e) {}
        }
        return;
      }
      var clear = event.target.closest("[data-notification-clear]");
      if (!clear) return;
      event.stopPropagation();
      hepiApi("/api/notifications/clear", { body: { id: clear.getAttribute("data-notification-clear") } }).then(loadNotifications);
    });
    document.addEventListener("click", function (event) {
      if (!wrap.contains(event.target)) wrap.querySelector(".notificationPanel").style.display = "none";
    });
    loadNotifications();
  }

  function requestAttendanceLocation(wrap) {
    var button = wrap.querySelector(".locationPermissionBtn");
    var status = wrap.querySelector(".locationPermissionStatus");
    if (!navigator.geolocation) {
      status.textContent = "Browser ini tidak mendukung akses lokasi.";
      return;
    }

    button.disabled = true;
    status.textContent = "Meminta izin lokasi...";
    navigator.geolocation.getCurrentPosition(function () {
      button.disabled = false;
      button.setAttribute("aria-label", "Izin lokasi sudah aktif");
      button.title = "Izin lokasi sudah aktif";
      status.textContent = "Izin lokasi aktif.";
      attendanceNavVisible = false;
      attendanceNavCheckStarted = false;
      renderNavbarLinks();
      maybeShowAttendanceNav();
    }, function (error) {
      button.disabled = false;
      if (error && error.code === 1) {
        status.textContent = "Izin ditolak. Aktifkan lokasi di pengaturan browser.";
      } else if (error && error.code === 3) {
        status.textContent = "Pemeriksaan lokasi terlalu lama. Coba tekan lagi.";
      } else {
        status.textContent = "Lokasi belum bisa dibaca. Pastikan GPS perangkat aktif.";
      }
    }, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 15000
    });
  }

  function loadPushStatus() {
    var wrap = document.getElementById("notificationCenter");
    if (!wrap || typeof window.getPushDiagnostic !== "function") return;
    var target = wrap.querySelector(".notificationPushSummary");
    window.getPushDiagnostic().then(function (status) {
      var permission = status.notificationPermission;
      var subscription = status.subscription ? "subscription aktif" : "belum terdaftar";
      var sw = status.serviceWorkerState || "belum aktif";
      target.textContent = "Izin: " + permission + " · SW: " + sw + " · " + subscription;
      target.title = status.endpoint || "Belum ada endpoint push";
    }).catch(function (error) {
      target.textContent = "Status push gagal dibaca: " + (error.message || "unknown error");
    });
  }

  function loadNotifications() {
    var wrap = document.getElementById("notificationCenter");
    if (!wrap) return;
    hepiApi("/api/notifications").then(function (result) {
      var items = (result && result.notifications) || [];
      var badge = wrap.querySelector(".notificationBadge");
      badge.textContent = items.length > 99 ? "99+" : String(items.length);
      badge.style.display = items.length ? "inline-flex" : "none";
      var target = wrap.querySelector(".notificationItems");
      target.innerHTML = items.length ? items.map(function (item) {
        var when = new Date(item.dateCreated).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
        return '<div class="notificationItem"><a href="' + notificationEscape(item.url || "/") + '" target="_top"><b>' + notificationEscape(item.title) + '</b><span>' + notificationEscape(item.body).replace(/\n/g, "<br>") + '</span><small>' + notificationEscape(when) + '</small></a><button type="button" aria-label="Hapus notifikasi" title="Hapus notifikasi" data-notification-clear="' + notificationEscape(item.id) + '">×</button></div>';
      }).join("") : '<div class="notificationEmpty">Tidak ada notifikasi.</div>';
    }).catch(function () {});
  }

  function loadSession() {
    hepiApi("/api/me").then(function (res) {
      sessionCheckFailed = false;
      session = (res && res.loggedIn) ? res : { loggedIn: false };
    }).catch(function () {
      sessionCheckFailed = true;
      session = { loggedIn: false };
    }).then(notifyReady);
  }

  function ssoErrorMessage(code) {
    var messages = {
      not_whitelisted: "Email kamu belum terdaftar sebagai agen. Hubungi admin untuk didaftarkan.",
      state: "Sesi login kedaluwarsa. Silakan coba login lagi.",
      oauth: "Login dengan Google gagal. Silakan coba lagi."
    };
    return messages[code] || "Login gagal. Silakan coba lagi.";
  }

  var pendingSsoError = new URLSearchParams(window.location.search).get("ssoError");

  function showPendingSsoError() {
    if (!pendingSsoError) return;
    var code = pendingSsoError;
    pendingSsoError = null;

    var url = new URL(window.location.href);
    url.searchParams.delete("ssoError");
    var newSearch = url.searchParams.toString();
    window.history.replaceState(null, "", window.location.pathname + (newSearch ? "?" + newSearch : ""));

    var msg = ssoErrorMessage(code);
    if (typeof window.showMessage === "function" && document.getElementById("messageModal")) {
      window.showMessage(msg);
    } else {
      alert(msg);
    }
  }

  window.hepiAuth = {
    onReady: function (cb) {
      if (isReady) cb(session);
      else readyCallbacks.push(cb);
    },
    getSession: function () { return session; },
    isLoggedIn: function () { return !!session.loggedIn; },
    isAdmin: isAdminStatus,
    canInputClosing: canInputClosing,
    isListingEditor: isListingEditor,
    hasFeature: hasFeature,
    soldWord: soldWord,
    getQueueCounts: function () { return queueCounts || {}; },
    getMenuInfo: function () { return menuInfo || {}; },
    refreshMenuInfo: loadMenuInfo,
    isAttendanceVisible: function () { return attendanceNavVisible; },
    getNama: function () { return session.nama || session.agentCode || ""; },
    getAgentCode: function () { return session.agentCode || ""; },
    getStatus: function () { return session.status || ""; },
    login: function (returnTo) {
      var target = returnTo || currentReturnTo();
      try {
        var targetUrl = new URL(target, window.location.origin);
        targetUrl.searchParams.delete("ssoError");
        target = targetUrl.pathname + targetUrl.search + targetUrl.hash;
      } catch (e) {}
      window.top.location.href = "/auth/google?returnTo=" + encodeURIComponent(target);
    },
    logout: function () {
      window.top.location.href = "/auth/logout";
    }
  };

  loadSession();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      renderNavbar();
      showPendingSsoError();
    });
  } else {
    renderNavbar();
    showPendingSsoError();
  }
})();
