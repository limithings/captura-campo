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
  var editandoId = null;             // id de la captura que se edita (o null = nueva)
  var gps = null;                    // {lat, lon, acc} o null
  var expertos = [];                 // catalogo cargado de expertos.json

  function nuevaCaptura() { return { fotos: [], audio: null }; }

  // ------------------------------------------------------------------ DOM
  var $ = function (id) { return document.getElementById(id); };
  var asuntoEl = $("asunto");
  var asuntoLabel = $("asuntoLabel");
  var expertoEl = $("experto");
  var expertoOtroEl = $("expertoOtro");
  var notaEl = $("nota");
  var gpsInfoEl = $("gpsInfo");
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
  function dbGet(id) {
    return new Promise(function (res, rej) {
      var r = tx("readonly").get(id); r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }
  function dbPut(reg) {
    return new Promise(function (res, rej) {
      var r = tx("readwrite").put(reg); r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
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
    return (nombre || "general").trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "_").slice(0, 60) || "general";
  }

  // ------------------------------------------------------------------ Experto / contexto
  function cargarExpertos() {
    return fetch("expertos.json").then(function (r) { return r.json(); }).then(function (j) {
      expertos = (j && j.expertos) || [];
    }).catch(function () { expertos = []; }).then(function () {
      pintarSelectExpertos();
    });
  }
  function pintarSelectExpertos() {
    var html = '<option value="General">General</option>';
    expertos.forEach(function (e) {
      html += '<option value="' + e.code + '">' + e.code + " — " + e.desc + '</option>';
    });
    html += '<option value="__otro__">Otro (escribir)</option>';
    expertoEl.innerHTML = html;
    aplicarExperto();
  }
  function expertoActual() {
    // Devuelve {code, desc, campo} del seleccionado (o texto libre)
    var val = expertoEl.value;
    if (val === "__otro__") return { code: (expertoOtroEl.value.trim() || "General"), desc: "", campo: "Asunto" };
    if (val === "General") return { code: "General", desc: "", campo: "Asunto" };
    for (var i = 0; i < expertos.length; i++) {
      if (expertos[i].code === val) return { code: expertos[i].code, desc: expertos[i].desc, campo: expertos[i].campo || "Asunto" };
    }
    return { code: val, desc: "", campo: "Asunto" };
  }
  function aplicarExperto() {
    var esOtro = expertoEl.value === "__otro__";
    expertoOtroEl.classList.toggle("oculto", !esOtro);
    var e = expertoActual();
    asuntoLabel.textContent = e.campo || "Asunto";
  }
  expertoEl.onchange = aplicarExperto;
  expertoOtroEl.oninput = function () {};

  // ------------------------------------------------------------------ GPS
  $("btnGps").onclick = function () {
    if (!navigator.geolocation) return toast("Este movil no da ubicacion", "error");
    gpsInfoEl.textContent = "Obteniendo ubicacion...";
    navigator.geolocation.getCurrentPosition(function (pos) {
      gps = { lat: +pos.coords.latitude.toFixed(6), lon: +pos.coords.longitude.toFixed(6), acc: Math.round(pos.coords.accuracy) };
      pintarGps();
    }, function () {
      gps = null; pintarGps(); toast("No se pudo obtener la ubicacion", "error");
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  };
  $("btnGpsBorrar").onclick = function () { gps = null; pintarGps(); };
  function pintarGps() {
    if (gps) {
      gpsInfoEl.textContent = gps.lat + ", " + gps.lon + " (±" + gps.acc + " m)";
      $("btnGpsBorrar").classList.remove("oculto");
    } else {
      gpsInfoEl.textContent = "Sin ubicacion";
      $("btnGpsBorrar").classList.add("oculto");
    }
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

  // ------------------------------------------------------------------ Guardar / actualizar captura
  $("btnGuardarCaptura").onclick = guardarCaptura;
  $("btnCancelarEdicion").onclick = function () { resetCaptura(); toast("Edicion cancelada"); };

  function guardarCaptura() {
    var asunto = asuntoEl.value.trim();
    var e = expertoActual();
    if (!asunto) { asuntoEl.focus(); return toast("Pon el nombre (" + (e.campo || "Asunto").toLowerCase() + ")", "error"); }
    if (!captura.fotos.length && !captura.audio && !notaEl.value.trim()) {
      return toast("Anade una foto, un audio o una nota", "error");
    }
    if (rec && rec.state !== "inactive") { return toast("Para la grabacion antes de guardar", "error"); }

    var reg = {
      experto: e.code,
      expertoDesc: e.desc || "",
      asunto: asunto,
      nota: notaEl.value.trim(),
      gps: gps,
      fecha: editandoId ? captura.fecha : new Date().toISOString(),
      fotos: captura.fotos.map(function (f) { return f.blob; }),
      audio: captura.audio ? captura.audio.blob : null,
      audioMime: captura.audio ? captura.audio.mime : null,
      audioDuracion: captura.audio ? captura.audio.duracion : 0
    };

    var op;
    if (editandoId) { reg.id = editandoId; op = dbPut(reg); } else { op = dbAdd(reg); }
    op.then(function () {
      var editado = !!editandoId;
      resetCaptura();
      refrescarContador();
      toast((editado ? "Captura actualizada: " : "Captura guardada: ") + asunto, "ok");
    }).catch(function () { toast("Error al guardar", "error"); });
  }
  function resetCaptura() {
    captura.fotos.forEach(function (f) { URL.revokeObjectURL(f.url); });
    captura = nuevaCaptura();
    asuntoEl.value = "";
    notaEl.value = "";
    gps = null; pintarGps();
    editandoId = null;
    $("btnGuardarCaptura").textContent = "Guardar captura";
    $("btnCancelarEdicion").classList.add("oculto");
    pintarGaleria();
    borrarAudio();
    cerrarCamara();
  }

  // Cargar una captura existente en el formulario para editarla
  function cargarParaEditar(it) {
    resetCaptura();
    editandoId = it.id;
    captura.fecha = it.fecha;
    // experto
    var code = it.experto || "General";
    var existe = (code === "General") || expertos.some(function (e) { return e.code === code; });
    if (existe) { expertoEl.value = code; expertoOtroEl.value = ""; }
    else { expertoEl.value = "__otro__"; expertoOtroEl.value = code; }
    aplicarExperto();
    asuntoEl.value = it.asunto || it.equipo || "";
    notaEl.value = it.nota || "";
    gps = it.gps || null; pintarGps();
    // fotos
    captura.fotos = (it.fotos || []).map(function (b) { return { blob: b, url: URL.createObjectURL(b) }; });
    pintarGaleria();
    // audio
    if (it.audio) {
      captura.audio = { blob: it.audio, mime: it.audioMime || "audio/webm", duracion: it.audioDuracion || 0 };
      recSegundos = it.audioDuracion || 0;
      recBytes = it.audio.size || 0;
      reproductor.src = URL.createObjectURL(it.audio);
      reproductor.classList.remove("oculto");
      setEstadoAudio("listo");
      actualizarMetrica();
    }
    $("btnGuardarCaptura").textContent = "Actualizar captura";
    $("btnCancelarEdicion").classList.remove("oculto");
    // ir a la pantalla de captura
    $("pantallaBandeja").classList.add("oculto");
    $("pantallaCaptura").classList.remove("oculto");
    window.scrollTo(0, 0);
  }

  // ------------------------------------------------------------------ Bandeja
  $("btnBandeja").onclick = abrirBandeja;
  $("btnVolver").onclick = function () { $("pantallaBandeja").classList.add("oculto"); $("pantallaCaptura").classList.remove("oculto"); };
  $("btnVaciar").onclick = vaciarBandeja;

  function refrescarContador() {
    contarBandeja().then(function (n) { contadorBandeja.textContent = n; });
  }
  function abrirBandeja() {
    $("pantallaCaptura").classList.add("oculto");
    $("pantallaBandeja").classList.remove("oculto");
    pintarBandeja();
  }
  // helpers de compat (capturas viejas usan "equipo")
  function asuntoDe(it) { return it.asunto || it.equipo || "sin nombre"; }
  function expertoDe(it) { return it.experto || "General"; }

  function pintarBandeja() {
    dbAll().then(function (items) {
      var lista = $("listaBandeja");
      lista.innerHTML = "";
      var vacia = items.length === 0;
      $("bandejaVacia").classList.toggle("oculto", !vacia);
      $("bandejaAyuda").classList.toggle("oculto", vacia);

      // Agrupar por experto, conservando orden de aparicion
      var grupos = {}; var orden = [];
      items.forEach(function (it) {
        var k = expertoDe(it);
        if (!grupos[k]) { grupos[k] = []; orden.push(k); }
        grupos[k].push(it);
      });

      orden.forEach(function (code) {
        var grupoItems = grupos[code];
        var desc = descExperto(code, grupoItems[0]);
        var cont = document.createElement("div");
        cont.className = "grupo";
        var head = document.createElement("div");
        head.className = "grupo-head";
        head.innerHTML =
          '<div class="grupo-info">' +
          '<div class="grupo-titulo"></div>' +
          (desc ? '<div class="grupo-desc"></div>' : '') +
          '</div>' +
          '<button class="grupo-export">Exportar (' + grupoItems.length + ')</button>';
        head.querySelector(".grupo-titulo").textContent = code;
        if (desc) head.querySelector(".grupo-desc").textContent = desc;
        head.querySelector(".grupo-export").onclick = function () { exportarExperto(code, grupoItems); };
        cont.appendChild(head);

        var cajas = document.createElement("div");
        cajas.className = "grupo-items";
        grupoItems.forEach(function (it) { cajas.appendChild(itemBandeja(it)); });
        cont.appendChild(cajas);
        lista.appendChild(cont);
      });
    });
  }
  function descExperto(code, ejemplo) {
    if (ejemplo && ejemplo.expertoDesc) return ejemplo.expertoDesc;
    for (var i = 0; i < expertos.length; i++) { if (expertos[i].code === code) return expertos[i].desc; }
    return "";
  }
  function itemBandeja(it) {
    var thumbSrc = (it.fotos && it.fotos.length) ? URL.createObjectURL(it.fotos[0]) : "";
    var fecha = new Date(it.fecha);
    var meta = (it.fotos ? it.fotos.length : 0) + " foto(s)" +
      (it.audio ? " · audio " + fmtDuracion(it.audioDuracion || 0) : " · sin audio") +
      (it.gps ? " · GPS" : "");
    var div = document.createElement("div");
    div.className = "item";
    div.innerHTML =
      (thumbSrc ? '<img class="item-thumb" src="' + thumbSrc + '">' : '<div class="item-thumb"></div>') +
      '<div class="item-body">' +
      '<div class="item-equipo"></div>' +
      (it.nota ? '<div class="item-nota"></div>' : '') +
      '<div class="item-meta">' + fecha.toLocaleString() + ' — ' + meta + '</div>' +
      '</div>' +
      '<div class="item-acciones">' +
      '<button class="item-editar">Editar</button>' +
      '<button class="item-del">Borrar</button>' +
      '</div>';
    div.querySelector(".item-equipo").textContent = asuntoDe(it);
    if (it.nota) div.querySelector(".item-nota").textContent = it.nota;
    div.querySelector(".item-editar").onclick = function () {
      dbGet(it.id).then(function (full) { if (full) cargarParaEditar(full); });
    };
    div.querySelector(".item-del").onclick = function () {
      confirmar('Borrar la captura "' + asuntoDe(it) + '"?').then(function (ok) {
        if (ok) dbDel(it.id).then(function () { pintarBandeja(); refrescarContador(); });
      });
    };
    return div;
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
  // Exporta UN experto en su propio ZIP (un ZIP = un contexto = una boveda destino)
  function exportarExperto(code, items) {
    if (!items.length) return;
    toast("Generando ZIP de " + code + "...");

    var ahora = new Date();
    var stamp = ahora.getFullYear() + "-" + dosCifras(ahora.getMonth() + 1) + "-" + dosCifras(ahora.getDate()) +
      "_" + dosCifras(ahora.getHours()) + dosCifras(ahora.getMinutes());
    var raiz = sanitizar(code) + "_" + stamp;
    var desc = descExperto(code, items[0]);

    var zip = new ZipWriter();
    zip.add(raiz + "/INDICE.md", textoIndice(code, desc, items, stamp), ahora);

    var i = 0;
    function siguiente() {
      if (i >= items.length) return finalizar(zip, raiz, code);
      var it = items[i];
      var idx = String(i + 1).padStart(3, "0");
      var carpeta = raiz + "/" + sanitizar(asuntoDe(it)) + "_" + idx + "/";
      var fechaIt = new Date(it.fecha);

      var tareas = [];
      (it.fotos || []).forEach(function (b, k) {
        tareas.push(b.arrayBuffer().then(function (buf) {
          zip.add(carpeta + "fotos/foto_" + dosCifras(k + 1) + ".jpg", new Uint8Array(buf), fechaIt);
        }));
      });
      if (it.audio) {
        tareas.push(it.audio.arrayBuffer().then(function (buf) {
          zip.add(carpeta + "voz." + extAudio(it.audioMime), new Uint8Array(buf), fechaIt);
        }));
      }
      if (it.nota) {
        zip.add(carpeta + "nota.txt", it.nota, fechaIt);
      }
      var meta = {
        experto: expertoDe(it),
        experto_desc: it.expertoDesc || desc || null,
        asunto: asuntoDe(it),
        fecha: it.fecha,
        nota: it.nota || "",
        n_fotos: it.fotos ? it.fotos.length : 0,
        audio: !!it.audio,
        audio_formato: it.audioMime || null,
        audio_duracion_seg: it.audioDuracion || 0,
        gps: it.gps || null
      };
      zip.add(carpeta + "meta.json", JSON.stringify(meta, null, 2), fechaIt);

      Promise.all(tareas).then(function () { i++; siguiente(); });
    }
    siguiente();
  }
  function finalizar(zip, raiz, code) {
    var blob = zip.generate();
    descargar(blob, raiz + ".zip");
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
  // Resumen del bloque: Vega/Claude lee SOLO este archivo y sabe repartir todo
  function textoIndice(code, desc, items, stamp) {
    var L = [];
    L.push("# Bloque " + code + (desc ? " (" + desc + ")" : ""));
    L.push("");
    L.push("- Experto: **" + code + "**" + (desc ? " — " + desc : ""));
    L.push("- Generado: " + stamp.replace("_", " "));
    L.push("- Capturas: " + items.length);
    L.push("");
    L.push("| # | " + (asuntoCampo(code) || "Asunto") + " | Nota | Fotos | Audio | GPS |");
    L.push("|---|---|---|---|---|---|");
    items.forEach(function (it, k) {
      var idx = String(k + 1).padStart(3, "0");
      var notaPrev = (it.nota || "").replace(/\s+/g, " ").trim();
      if (notaPrev.length > 50) notaPrev = notaPrev.slice(0, 50) + "...";
      var audio = it.audio ? fmtDuracion(it.audioDuracion || 0) : "-";
      var g = it.gps ? (it.gps.lat + "," + it.gps.lon) : "-";
      L.push("| " + idx + " | " + asuntoDe(it) + " | " + (notaPrev || "-") + " | " +
        (it.fotos ? it.fotos.length : 0) + " | " + audio + " | " + g + " |");
    });
    L.push("");
    L.push("## Estructura");
    L.push("Cada carpeta `<asunto>_NNN/` contiene:");
    L.push("- `meta.json` -> experto, asunto, fecha, nota, fotos, audio, gps");
    L.push("- `fotos/` -> foto_01.jpg, foto_02.jpg, ...");
    L.push("- `voz.webm` -> nota de voz (puede no existir)");
    L.push("- `nota.txt` -> texto escrito (puede no existir)");
    L.push("");
    L.push("Procesar: transcribir el audio y volcar a la boveda **" + code + "** en Obsidian (Vega / Claude).");
    return L.join("\n");
  }
  function asuntoCampo(code) {
    for (var i = 0; i < expertos.length; i++) { if (expertos[i].code === code) return expertos[i].campo; }
    return null;
  }

  // ------------------------------------------------------------------ Service Worker
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }

  // ------------------------------------------------------------------ Init
  setEstadoAudio("idle");
  pintarGps();
  cargarExpertos();
  abrirDB().then(function () { refrescarContador(); }).catch(function () {
    toast("No se pudo abrir el almacen local", "error");
  });
})();
