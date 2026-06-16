/* ===== Captura de Campo — logica ===== */
/* App personal: por cada equipo -> nombre + N fotos + 1 audio (puede ser largo).
   Las capturas se acumulan en una bandeja (IndexedDB) y se exportan en bloque (.zip).
   El procesado posterior (transcribir, Obsidian) es manual, fuera de esta app. */

(function () {
  "use strict";

  // ------------------------------------------------------------------ Estado
  var captura = nuevaCaptura();      // captura en edicion (en memoria)
  var stream = null;                 // stream de camara activo
  var rec = null;                    // MediaRecorder
  var recChunks = [];
  var recMime = "";
  var recBytes = 0;
  var recSegundos = 0;
  var recTimer = null;
  var recEstado = "idle";            // idle | grabando | pausado | listo

  function nuevaCaptura() { return { fotos: [], audio: null }; }

  // ------------------------------------------------------------------ DOM
  var $ = function (id) { return document.getElementById(id); };
  var equipoEl = $("equipo");
  var galeriaEl = $("galeria");
  var contadorFotos = $("contadorFotos");
  var camaraWrap = $("camaraWrap");
  var video = $("video");
  var lienzo = $("lienzo");

  var audioEstadoEl = $("audioEstado");
  var audioMetricaEl = $("audioMetrica");
  var reproductor = $("reproductor");

  var contadorBandeja = $("contadorBandeja");

  // ------------------------------------------------------------------ IndexedDB
  var db = null;
  function abrirDB() {
    return new Promise(function (res, rej) {
      var req = indexedDB.open("capturaCampo", 1);
      req.onupgradeneeded = function (e) {
        var d = e.target.result;
        if (!d.objectStoreNames.contains("capturas")) {
          d.createObjectStore("capturas", { keyPath: "id", autoIncrement: true });
        }
      };
      req.onsuccess = function () { db = req.result; res(db); };
      req.onerror = function () { rej(req.error); };
    });
  }
  function tx(modo) { return db.transaction("capturas", modo).objectStore("capturas"); }
  function dbAdd(reg) {
    return new Promise(function (res, rej) {
      var r = tx("readwrite").add(reg); r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }
  function dbAll() {
    return new Promise(function (res, rej) {
      var r = tx("readonly").getAll(); r.onsuccess = function () { res(r.result || []); }; r.onerror = function () { rej(r.error); };
    });
  }
  function dbDel(id) {
    return new Promise(function (res, rej) {
      var r = tx("readwrite").delete(id); r.onsuccess = function () { res(); }; r.onerror = function () { rej(r.error); };
    });
  }
  function dbClear() {
    return new Promise(function (res, rej) {
      var r = tx("readwrite").clear(); r.onsuccess = function () { res(); }; r.onerror = function () { rej(r.error); };
    });
  }
  function contarBandeja() {
    return new Promise(function (res, rej) {
      var r = tx("readonly").count(); r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }

  // ------------------------------------------------------------------ Helpers UI
  var toastTimer = null;
  function toast(msg, tipo) {
    var t = $("toast");
    t.textContent = msg;
    t.className = "toast " + (tipo || "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add("oculto"); }, 2600);
  }
  function confirmar(texto) {
    return new Promise(function (res) {
      var fondo = $("modalFondo");
      $("modalTexto").textContent = texto;
      fondo.classList.remove("oculto");
      function cerrar(v) {
        fondo.classList.add("oculto");
        $("modalAceptar").onclick = null;
        $("modalCancelar").onclick = null;
        res(v);
      }
      $("modalAceptar").onclick = function () { cerrar(true); };
      $("modalCancelar").onclick = function () { cerrar(false); };
    });
  }
  function dosCifras(n) { return (n < 10 ? "0" : "") + n; }
  function fmtDuracion(seg) {
    var h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60), s = seg % 60;
    return (h > 0 ? dosCifras(h) + ":" : "") + dosCifras(m) + ":" + dosCifras(s);
  }
  function fmtTam(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  }
  function sanitizar(nombre) {
    return (nombre || "equipo").trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "_").slice(0, 60) || "equipo";
  }

  // ------------------------------------------------------------------ Camara
  $("btnAbrirCamara").onclick = abrirCamara;
  $("btnCerrarCamara").onclick = cerrarCamara;
  $("btnDisparar").onclick = disparar;
  $("btnGaleria").onclick = function () { $("inputGaleria").click(); };
  $("inputGaleria").onchange = function (e) {
    var archivos = Array.from(e.target.files || []);
    if (!archivos.length) return;
    var pendientes = archivos.length;
    archivos.forEach(function (f) {
      var reader = new FileReader();
      reader.onload = function (ev) {
        var arr = new Uint8Array(ev.target.result);
        var blob = new Blob([arr], { type: f.type || "image/jpeg" });
        captura.fotos.push({ blob: blob, url: URL.createObjectURL(blob) });
        pendientes--;
        if (!pendientes) { pintarGaleria(); toast(archivos.length + " foto(s) importada(s)", "ok"); }
      };
      reader.readAsArrayBuffer(f);
    });
    e.target.value = "";
  };

  function abrirCamara() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return toast("Este navegador no permite usar la camara", "error");
    }
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } }, audio: false
    }).then(function (s) {
      stream = s;
      video.srcObject = s;
      video.play();
      camaraWrap.classList.remove("oculto");
    }).catch(function () {
      toast("No se pudo abrir la camara (permiso?)", "error");
    });
  }
  function cerrarCamara() {
    camaraWrap.classList.add("oculto");
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    video.srcObject = null;
  }
  function disparar() {
    if (!video.videoWidth) return;
    lienzo.width = video.videoWidth;
    lienzo.height = video.videoHeight;
    lienzo.getContext("2d").drawImage(video, 0, 0);
    lienzo.toBlob(function (blob) {
      if (!blob) return;
      var foto = { blob: blob, url: URL.createObjectURL(blob) };
      captura.fotos.push(foto);
      pintarGaleria();
    }, "image/jpeg", 0.85);
  }
  function pintarGaleria() {
    galeriaEl.innerHTML = "";
    captura.fotos.forEach(function (f, i) {
      var d = document.createElement("div");
      d.className = "thumb";
      d.innerHTML = '<img src="' + f.url + '" alt="foto ' + (i + 1) + '">' +
        '<button class="del" aria-label="Borrar foto">x</button>';
      d.querySelector(".del").onclick = function () {
        URL.revokeObjectURL(f.url);
        captura.fotos.splice(i, 1);
        pintarGaleria();
      };
      galeriaEl.appendChild(d);
    });
    contadorFotos.textContent = "(" + captura.fotos.length + ")";
  }

  // ------------------------------------------------------------------ Audio
  $("btnGrabar").onclick = grabar;
  $("btnPausa").onclick = pausaReanuda;
  $("btnParar").onclick = parar;
  $("btnBorrarAudio").onclick = borrarAudio;

  function mejorMime() {
    var cands = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
    for (var i = 0; i < cands.length; i++) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(cands[i])) return cands[i];
    }
    return "";
  }
  function grabar() {
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      return toast("Este navegador no permite grabar audio", "error");
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
      recMime = mejorMime();
      recChunks = []; recBytes = 0; recSegundos = 0;
      try {
        rec = recMime ? new MediaRecorder(s, { mimeType: recMime }) : new MediaRecorder(s);
      } catch (e) { rec = new MediaRecorder(s); }
      recMime = rec.mimeType || recMime || "audio/webm";

      rec.ondataavailable = function (e) {
        if (e.data && e.data.size) { recChunks.push(e.data); recBytes += e.data.size; actualizarMetrica(); }
      };
      rec.onstop = function () {
        s.getTracks().forEach(function (t) { t.stop(); });
        var blob = new Blob(recChunks, { type: recMime });
        captura.audio = { blob: blob, mime: recMime, duracion: recSegundos };
        reproductor.src = URL.createObjectURL(blob);
        reproductor.classList.remove("oculto");
        setEstadoAudio("listo");
      };
      // timeslice 1s: los datos llegan por trozos (no se acumula 1h en RAM de golpe)
      rec.start(1000);
      setEstadoAudio("grabando");
      arrancarTimer();
    }).catch(function () {
      toast("No se pudo acceder al microfono (permiso?)", "error");
    });
  }
  function pausaReanuda() {
    if (!rec) return;
    if (rec.state === "recording") { rec.pause(); pararTimer(); setEstadoAudio("pausado"); }
    else if (rec.state === "paused") { rec.resume(); arrancarTimer(); setEstadoAudio("grabando"); }
  }
  function parar() {
    if (rec && rec.state !== "inactive") { rec.stop(); pararTimer(); }
  }
  function borrarAudio() {
    captura.audio = null;
    reproductor.pause(); reproductor.removeAttribute("src"); reproductor.classList.add("oculto");
    recSegundos = 0; recBytes = 0;
    setEstadoAudio("idle");
  }
  function arrancarTimer() {
    pararTimer();
    recTimer = setInterval(function () { recSegundos++; actualizarMetrica(); }, 1000);
  }
  function pararTimer() { if (recTimer) { clearInterval(recTimer); recTimer = null; } }
  function actualizarMetrica() {
    audioMetricaEl.textContent = fmtDuracion(recSegundos) + " · " + fmtTam(recBytes);
  }
  function setEstadoAudio(estado) {
    recEstado = estado;
    var txt = { idle: "Sin grabar", grabando: "Grabando", pausado: "En pausa", listo: "Grabado" }[estado];
    audioEstadoEl.textContent = txt;
    audioEstadoEl.className = "audio-estado " + (estado === "idle" ? "" : estado);
    $("btnGrabar").classList.toggle("oculto", estado !== "idle");
    $("btnPausa").classList.toggle("oculto", !(estado === "grabando" || estado === "pausado"));
    $("btnParar").classList.toggle("oculto", !(estado === "grabando" || estado === "pausado"));
    $("btnBorrarAudio").classList.toggle("oculto", estado !== "listo");
    $("btnPausa").textContent = estado === "pausado" ? "Reanudar" : "Pausa";
    if (estado === "idle") audioMetricaEl.textContent = "00:00 · 0 KB";
  }

  // ------------------------------------------------------------------ Guardar captura
  $("btnGuardarCaptura").onclick = guardarCaptura;

  function guardarCaptura() {
    var equipo = equipoEl.value.trim();
    if (!equipo) { equipoEl.focus(); return toast("Pon el nombre del equipo", "error"); }
    if (!captura.fotos.length && !captura.audio) { return toast("Anade al menos una foto o un audio", "error"); }
    if (rec && rec.state !== "inactive") { return toast("Para la grabacion antes de guardar", "error"); }

    var ahora = new Date();
    var reg = {
      equipo: equipo,
      fecha: ahora.toISOString(),
      fotos: captura.fotos.map(function (f) { return f.blob; }),
      audio: captura.audio ? captura.audio.blob : null,
      audioMime: captura.audio ? captura.audio.mime : null,
      audioDuracion: captura.audio ? captura.audio.duracion : 0
    };
    dbAdd(reg).then(function () {
      resetCaptura();
      refrescarContador();
      toast("Captura guardada: " + equipo, "ok");
    }).catch(function () { toast("Error al guardar", "error"); });
  }
  function resetCaptura() {
    captura.fotos.forEach(function (f) { URL.revokeObjectURL(f.url); });
    captura = nuevaCaptura();
    equipoEl.value = "";
    pintarGaleria();
    borrarAudio();
    cerrarCamara();
  }

  // ------------------------------------------------------------------ Bandeja
  $("btnBandeja").onclick = abrirBandeja;
  $("btnVolver").onclick = function () { $("pantallaBandeja").classList.add("oculto"); $("pantallaCaptura").classList.remove("oculto"); };
  $("btnVaciar").onclick = vaciarBandeja;
  $("btnExportar").onclick = exportar;

  function refrescarContador() {
    contarBandeja().then(function (n) { contadorBandeja.textContent = n; });
  }
  function abrirBandeja() {
    $("pantallaCaptura").classList.add("oculto");
    $("pantallaBandeja").classList.remove("oculto");
    pintarBandeja();
  }
  function pintarBandeja() {
    dbAll().then(function (items) {
      var lista = $("listaBandeja");
      lista.innerHTML = "";
      $("bandejaVacia").classList.toggle("oculto", items.length > 0);
      items.forEach(function (it) {
        var thumbSrc = (it.fotos && it.fotos.length) ? URL.createObjectURL(it.fotos[0]) : "";
        var fecha = new Date(it.fecha);
        var meta = (it.fotos ? it.fotos.length : 0) + " foto(s)" +
          (it.audio ? " · audio " + fmtDuracion(it.audioDuracion || 0) : " · sin audio");
        var div = document.createElement("div");
        div.className = "item";
        div.innerHTML =
          (thumbSrc ? '<img class="item-thumb" src="' + thumbSrc + '">' : '<div class="item-thumb"></div>') +
          '<div class="item-body">' +
          '<div class="item-equipo"></div>' +
          '<div class="item-meta">' + fecha.toLocaleString() + ' — ' + meta + '</div>' +
          '</div>' +
          '<button class="item-del">Borrar</button>';
        div.querySelector(".item-equipo").textContent = it.equipo;
        div.querySelector(".item-del").onclick = function () {
          confirmar('Borrar la captura "' + it.equipo + '"?').then(function (ok) {
            if (ok) dbDel(it.id).then(function () { pintarBandeja(); refrescarContador(); });
          });
        };
        lista.appendChild(div);
      });
    });
  }
  function vaciarBandeja() {
    contarBandeja().then(function (n) {
      if (!n) return toast("La bandeja ya esta vacia");
      confirmar("Vaciar la bandeja? Se borraran " + n + " capturas. Exporta antes si las necesitas.").then(function (ok) {
        if (ok) dbClear().then(function () { pintarBandeja(); refrescarContador(); toast("Bandeja vaciada", "ok"); });
      });
    });
  }

  // ------------------------------------------------------------------ Exportar bloque .zip
  function extAudio(mime) {
    if (!mime) return "webm";
    if (mime.indexOf("ogg") >= 0) return "ogg";
    if (mime.indexOf("mp4") >= 0) return "m4a";
    return "webm";
  }
  function exportar() {
    dbAll().then(function (items) {
      if (!items.length) return toast("No hay capturas que exportar", "error");
      toast("Generando bloque...");

      var ahora = new Date();
      var stamp = ahora.getFullYear() + "-" + dosCifras(ahora.getMonth() + 1) + "-" + dosCifras(ahora.getDate()) +
        "_" + dosCifras(ahora.getHours()) + dosCifras(ahora.getMinutes());
      var raiz = "captura_" + stamp;

      var zip = new ZipWriter();
      zip.add(raiz + "/LEEME.txt", textoLeeme(items.length, stamp), ahora);

      // Procesa cada captura en cadena (await secuencial para no saturar memoria)
      var i = 0;
      function siguiente() {
        if (i >= items.length) return finalizar(zip, raiz);
        var it = items[i];
        var idx = String(i + 1).padStart(3, "0");
        var carpeta = raiz + "/" + sanitizar(it.equipo) + "_" + idx + "/";

        var tareas = [];
        // fotos
        (it.fotos || []).forEach(function (b, k) {
          tareas.push(b.arrayBuffer().then(function (buf) {
            zip.add(carpeta + "fotos/foto_" + dosCifras(k + 1) + ".jpg", new Uint8Array(buf), new Date(it.fecha));
          }));
        });
        // audio
        if (it.audio) {
          tareas.push(it.audio.arrayBuffer().then(function (buf) {
            zip.add(carpeta + "voz." + extAudio(it.audioMime), new Uint8Array(buf), new Date(it.fecha));
          }));
        }
        // meta
        var meta = {
          equipo: it.equipo,
          fecha: it.fecha,
          n_fotos: it.fotos ? it.fotos.length : 0,
          audio: !!it.audio,
          audio_formato: it.audioMime || null,
          audio_duracion_seg: it.audioDuracion || 0
        };
        zip.add(carpeta + "meta.json", JSON.stringify(meta, null, 2), new Date(it.fecha));

        Promise.all(tareas).then(function () { i++; siguiente(); });
      }
      siguiente();
    });
  }
  function finalizar(zip, raiz) {
    var blob = zip.generate();
    var nombre = raiz + ".zip";
    descargar(blob, nombre);
  }
  function descargar(blob, nombre) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = nombre;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 6000);
    // En movil: Chrome muestra la notificacion de descarga abajo con un boton Compartir
    // Ese boton abre el menu completo de Android (Gmail, Drive, WhatsApp...)
    var esMobil = /Android|iPhone|iPad/i.test(navigator.userAgent);
    if (esMobil) {
      toast("ZIP guardado — pulsa Compartir en la notif. de descarga para enviarlo", "ok");
    } else {
      toast("Bloque descargado: " + nombre, "ok");
    }
  }
  function textoLeeme(n, stamp) {
    return [
      "BLOQUE DE CAPTURAS DE CAMPO",
      "Generado: " + stamp,
      "Capturas: " + n,
      "",
      "Estructura:",
      "  <equipo>_NNN/",
      "     meta.json   -> equipo, fecha, nº fotos, datos del audio",
      "     fotos/       -> foto_01.jpg, foto_02.jpg, ...",
      "     voz.webm     -> nota de voz (puede no existir)",
      "",
      "Cada carpeta es un equipo: nombre + fotos + audio describiendo el equipo.",
      "Procesar despues: transcribir el audio y volcar a Obsidian (manual / Vega / Claude)."
    ].join("\n");
  }

  // ------------------------------------------------------------------ Service Worker
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }

  // ------------------------------------------------------------------ Init
  setEstadoAudio("idle");
  abrirDB().then(function () { refrescarContador(); }).catch(function () {
    toast("No se pudo abrir el almacen local", "error");
  });
})();
