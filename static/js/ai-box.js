// "Isi dari teks" on the forms of Leads and Jadwal Survey: a box to paste a
// chat in, folded until it is used. The page says how its own form is filled.
// Nothing is saved: the agent checks the form and presses Simpan.
(function() {
  "use strict";

  var CSS = ".aiBox summary{min-height:28px;cursor:pointer;font-weight:700;color:#0d47a1}"
    + ".aiBox textarea{width:100%;box-sizing:border-box;min-height:96px;margin-top:8px;font-size:16px;line-height:1.45;resize:vertical}"
    + ".aiBox button{width:auto!important;min-height:42px;margin-top:8px;padding:8px 16px!important;font-size:15px!important;border-radius:10px!important}"
    + ".aiBox p{margin:8px 0 0;font-size:.87em;line-height:1.45;color:#546e7a;overflow-wrap:anywhere}"
    + ".aiBox .aiBoxDone{padding:9px 12px;border-radius:10px;background:#eef5ff;color:#263238}"
    + ".aiBox .aiBoxDone.bad{background:#fdecea;color:#8c1d18}";

  function css() {
    if (document.getElementById("aiBoxCss")) return;
    var style = document.createElement("style");
    style.id = "aiBoxCss";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // "Sabtu, 2 Januari": with the weekday, so a wrong date stands out.
  function day(key) {
    return new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(key + "T00:00:00Z"));
  }

  // options: on, url, placeholder, name() (the client), nameInput, and
  // fill(isi), which gives { done: [labels], note }.
  function mount(box, options) {
    box.innerHTML = "";
    box.style.display = options.on ? "" : "none";
    if (!options.on) return;
    css();
    box.innerHTML = '<details class="aiBox"><summary>✨ Isi dari teks dengan AI</summary>'
      + '<textarea maxlength="4000" aria-label="Teks untuk dibaca AI"></textarea>'
      + '<button type="button">Isi form</button>'
      + '<p>Nama kliennya, nama lain yang dikenali, dan nomor HP disamarkan sebelum dikirim ke AI. Jangan tempel data KTP, penghasilan, atau kesehatan.</p>'
      + '<p class="aiBoxDone" role="status" style="display:none"></p></details>';
    var text = box.querySelector("textarea"), button = box.querySelector("button"), result = box.querySelector(".aiBoxDone");
    text.placeholder = options.placeholder;
    function say(message, bad) {
      result.textContent = message;
      result.classList.toggle("bad", !!bad);
      result.style.display = "";
    }
    button.addEventListener("click", function() {
      var nama = options.name();
      if (!nama) { options.nameInput.focus(); return say("Isi nama kliennya dulu, supaya bisa disamarkan.", true); }
      if (!text.value.trim()) { text.focus(); return say("Tempel teksnya dulu.", true); }
      button.disabled = true;
      button.textContent = "Membaca...";
      hepiApi(options.url, { body: { nama: nama, teks: text.value.trim() }, timeoutMs: 60000 }).then(function(res) {
        // The form may have been left or opened for somebody else meanwhile.
        if (!box.contains(button)) return;
        if (options.name() !== nama) return say("Nama kliennya berubah, jadi form tidak diisi. Coba lagi.", true);
        var filled = options.fill(res.isi);
        if (!filled.done.length) return say("Tidak ada yang bisa diisi dari teks ini. " + filled.note, true);
        say("Terisi: " + filled.done.join(", ") + ". " + (filled.note ? filled.note + " " : "") + "Periksa dulu, lalu tekan Simpan.");
      }).catch(function(err) {
        say(err && err.message ? err.message : String(err), true);
      }).then(function() {
        button.disabled = false;
        button.textContent = "Isi form";
      });
    });
  }

  window.hepiAiBox = { mount: mount, day: day };
})();
