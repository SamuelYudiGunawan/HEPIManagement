// Shrinks a phone photo before it is uploaded: at most maxDim pixels on the
// long side, saved as JPEG. Photos that are already small, PDFs, GIFs and
// anything the browser cannot open (for example HEIC on some Android phones)
// are uploaded as they are, so this step never makes an upload fail.
(function () {
  function loadImage(file) {
    function viaImg() {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("decode")); };
        img.src = url;
      });
    }
    if (typeof createImageBitmap === "function") {
      return createImageBitmap(file, { imageOrientation: "from-image" }).catch(viaImg);
    }
    return viaImg();
  }

  // opts: { maxDim (1920), quality (0.85), minBytes (1 MB: smaller photos
  // that already fit maxDim are left alone) }. Resolves to a File.
  window.hepiShrinkPhoto = function (file, opts) {
    opts = opts || {};
    var maxDim = opts.maxDim || 1920;
    var quality = opts.quality || 0.85;
    var minBytes = opts.minBytes == null ? 1024 * 1024 : opts.minBytes;
    var type = String((file && file.type) || "").toLowerCase();
    if (!file || !/^image\/(jpeg|jpg|png|webp|heic|heif)$/.test(type)) return Promise.resolve(file);

    return loadImage(file).then(function (source) {
      var w = source.width, h = source.height;
      if (!w || !h) return file;
      var scale = Math.min(1, maxDim / Math.max(w, h));
      if (scale === 1 && file.size <= minBytes) return file;
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      var ctx = canvas.getContext("2d");
      // JPEG has no transparency; a white page reads better than black.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      if (typeof source.close === "function") source.close();
      return new Promise(function (resolve) {
        canvas.toBlob(function (blob) {
          if (!blob || blob.size >= file.size) return resolve(file);
          var name = String(file.name || "foto").replace(/\.[^.]*$/, "") + ".jpg";
          try {
            resolve(new File([blob], name, { type: "image/jpeg", lastModified: Date.now() }));
          } catch (e) {
            resolve(file);
          }
        }, "image/jpeg", quality);
      });
    }).catch(function () { return file; });
  };
})();
