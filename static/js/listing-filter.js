// Which listings pass the filters of Cari Listing. Cari Listing and Peta both
// use this file, so the same filters always find the same listings.
//
//   var passes = hepiListingFilter.create(state, listings);
//   listings.filter(passes);
//
// state: the raw values of the filter fields, by their ids on Cari Listing
// (keyword, kategori, tipe, hargaMin, ... periodeEndTahun).
(function () {
  "use strict";

  var BULAN = {
    januari: 0, februari: 1, maret: 2, april: 3, mei: 4, juni: 5,
    juli: 6, agustus: 7, september: 8, oktober: 9, november: 10, desember: 11
  };

  // Keywords that say what kind of listing it is: a listing must have all of
  // them, while of the area words one is enough.
  var TYPE_WORDS = [
    "jual", "sewa", "rumah", "tanah", "ruko", "apartemen",
    "gudang", "kost", "kantor", "pabrik"
  ];

  function text(v) {
    return String(v == null ? "" : v);
  }

  function norm(v) {
    return text(v).toLowerCase().trim();
  }

  function isSold(item) {
    return norm(item && item.sold) === "ya";
  }

  function isHot(item) {
    return norm(item && item.hot) === "ya";
  }

  // "Desember 2026" -> 1 December 2026.
  function monthDate(value) {
    var p = norm(value).split(" ");
    if (p.length < 2) return new Date(2000, 0, 1);
    var bulan = Object.prototype.hasOwnProperty.call(BULAN, p[0]) ? BULAN[p[0]] : 0;
    var tahun = parseInt(p[1], 10);
    if (isNaN(tahun)) tahun = 2000;
    if (tahun < 100) tahun += 2000;
    return new Date(tahun, bulan, 1);
  }

  // Lowercased search text and the month as a number, worked out once per
  // listing instead of on every search and every sort comparison. Kept
  // out of JSON and Object.assign (not enumerable).
  function info(x) {
    if (x._search) return x._search;
    var made = {
      areaT: norm(x.area),
      agenT: norm(x.agen),
      kodeAgenT: norm(x.kodeAgen),
      nameT: norm(x.fileName),
      bulanTahunTime: monthDate(x.bulanTahun).getTime()
    };
    made.textLengkap = [made.areaT, made.agenT, made.kodeAgenT, norm(x.tipe), norm(x.kategori), made.nameT].join(" ");
    Object.defineProperty(x, "_search", { value: made, enumerable: false, writable: true, configurable: true });
    return made;
  }

  function list(value) {
    return text(value).split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  }

  // Prices are typed in juta ("1.500" is 1,5 miliar).
  function juta(value, fallback) {
    var raw = text(value).replace(/\./g, "").replace(/,/g, "").trim();
    return raw ? (Number(raw) || 0) * 1000000 : fallback;
  }

  // Start and end of the Periode filter in ms (end not included), null when
  // open. A month without a year means this year (for the end: the start's
  // year); a year without a month starts in January and ends in December.
  function periode(state) {
    var now = String(new Date().getFullYear());
    var startBulan = text(state.periodeStartBulan).trim();
    var endBulan = text(state.periodeEndBulan).trim();
    var startTahun = text(state.periodeStartTahun).trim() || (startBulan ? now : "");
    var endTahun = text(state.periodeEndTahun).trim() || (endBulan ? (startTahun || now) : "");
    var end = null;
    if (endTahun) {
      end = monthDate((endBulan || "desember") + " " + endTahun);
      end.setMonth(end.getMonth() + 1);
    }
    return {
      start: startTahun ? monthDate((startBulan || "januari") + " " + startTahun).getTime() : null,
      end: end ? end.getTime() : null
    };
  }

  function create(state, listings) {
    state = state || {};
    var must = [];
    var places = [];
    var words = norm(state.keyword).split(",").map(function (k) { return k.trim(); }).filter(Boolean);
    if (words.length) {
      // An agent's name or code is a "must" word too.
      var agents = {};
      (listings || []).forEach(function (x) {
        if (!x) return;
        agents[" " + info(x).agenT] = true;
        agents[" " + info(x).kodeAgenT] = true;
      });
      words.forEach(function (w) {
        (agents[" " + w] || TYPE_WORDS.indexOf(w) >= 0 ? must : places).push(w);
      });
    }

    var kategori = text(state.kategori).trim();
    var furnished = text(state.furnished).trim();
    var tipe = list(state.tipe);
    var hadap = list(state.hadap);
    var hargaMin = juta(state.hargaMin, 0);
    var hargaMax = juta(state.hargaMax, 999999999999);
    var range = function (id) {
      return [Number(state[id + "Min"] || 0), Number(state[id + "Max"] || 999999999)];
    };
    var LT = range("lt"), LB = range("lb"), KT = range("kt"), KM = range("km");
    var waktu = periode(state);

    function passes(x) {
      if (!x) return false;
      var s = info(x);
      var harga = Number(x.harga || 0);
      var lt = Number(x.luasTanah || 0);
      var lb = Number(x.luasBangunan || 0);
      var kt = parseInt(String(x.kamarTidur || "0"), 10) || 0;
      var km = parseInt(String(x.kamarMandi || "0"), 10) || 0;

      if (waktu.start !== null && s.bulanTahunTime < waktu.start) return false;
      if (waktu.end !== null && s.bulanTahunTime >= waktu.end) return false;
      if (!must.every(function (w) { return s.textLengkap.indexOf(w) >= 0; })) return false;
      if (places.length && !places.some(function (w) {
        return s.areaT.indexOf(w) >= 0 || s.nameT.indexOf(w) >= 0 || s.agenT.indexOf(w) >= 0 || s.kodeAgenT.indexOf(w) >= 0;
      })) return false;

      return (!kategori || x.kategori === kategori)
        && (!tipe.length || tipe.indexOf(x.tipe) >= 0)
        && harga >= hargaMin && harga <= hargaMax
        && lt >= LT[0] && lt <= LT[1]
        && lb >= LB[0] && lb <= LB[1]
        && kt >= KT[0] && kt <= KT[1]
        && km >= KM[0] && km <= KM[1]
        // When a Hadap filter is active, don't hard-exclude listings that
        // simply have no hadap data on file: they are shown too, just below
        // the ones that actually match (see hadapUnknown).
        && (!hadap.length || hadap.indexOf(x.hadap) >= 0 || !x.hadap)
        && (!furnished || x.furnished === furnished);
    }

    // Passes the Hadap filter only because its hadap is not filled in.
    passes.hadapUnknown = function (x) {
      return hadap.length > 0 && !x.hadap;
    };
    return passes;
  }

  window.hepiListingFilter = { create: create, info: info, isSold: isSold, isHot: isHot };
})();
