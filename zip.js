/* ===== Minimal ZIP writer (STORE / sin compresion) =====
 * Suficiente para fotos JPEG y audio Opus (ya comprimidos).
 * Sin dependencias. Genera un Blob .zip valido descargable.
 * Uso:
 *   const zip = new ZipWriter();
 *   zip.add("carpeta/archivo.txt", uint8Array, dateOpcional);
 *   const blob = zip.generate();  // Blob ("application/zip")
 */
(function (global) {
  "use strict";

  // Tabla CRC32
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) {
      c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // Fecha/hora en formato DOS
  function dosDateTime(d) {
    d = d || new Date();
    var time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    var date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { time: time & 0xFFFF, date: date & 0xFFFF };
  }

  var encoder = new TextEncoder();

  function ZipWriter() {
    this.files = [];   // {nameBytes, data, crc, dt}
  }

  ZipWriter.prototype.add = function (name, data, date) {
    if (typeof data === "string") data = encoder.encode(data);
    if (data instanceof ArrayBuffer) data = new Uint8Array(data);
    this.files.push({
      nameBytes: encoder.encode(name),
      data: data,
      crc: crc32(data),
      dt: dosDateTime(date)
    });
  };

  ZipWriter.prototype.generate = function () {
    var parts = [];          // array de Uint8Array
    var central = [];
    var offset = 0;

    function u16(v) { return new Uint8Array([v & 0xFF, (v >>> 8) & 0xFF]); }
    function u32(v) { return new Uint8Array([v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]); }

    var FLAG_UTF8 = 0x0800;

    this.files.forEach(function (f) {
      // ---- Local file header ----
      var lh = [];
      lh.push(u32(0x04034b50));     // firma
      lh.push(u16(20));             // version necesaria
      lh.push(u16(FLAG_UTF8));      // flags (nombre en UTF-8)
      lh.push(u16(0));              // metodo 0 = store
      lh.push(u16(f.dt.time));
      lh.push(u16(f.dt.date));
      lh.push(u32(f.crc));
      lh.push(u32(f.data.length));  // tam comprimido
      lh.push(u32(f.data.length));  // tam original
      lh.push(u16(f.nameBytes.length));
      lh.push(u16(0));              // extra field length
      lh.push(f.nameBytes);
      var localHeader = concat(lh);

      parts.push(localHeader);
      parts.push(f.data);

      // ---- Central directory header ----
      var ch = [];
      ch.push(u32(0x02014b50));
      ch.push(u16(20));             // version creado
      ch.push(u16(20));             // version necesaria
      ch.push(u16(FLAG_UTF8));
      ch.push(u16(0));              // metodo
      ch.push(u16(f.dt.time));
      ch.push(u16(f.dt.date));
      ch.push(u32(f.crc));
      ch.push(u32(f.data.length));
      ch.push(u32(f.data.length));
      ch.push(u16(f.nameBytes.length));
      ch.push(u16(0));              // extra
      ch.push(u16(0));              // comentario
      ch.push(u16(0));              // disco
      ch.push(u16(0));              // atributos internos
      ch.push(u32(0));              // atributos externos
      ch.push(u32(offset));         // offset del local header
      ch.push(f.nameBytes);
      central.push(concat(ch));

      offset += localHeader.length + f.data.length;
    });

    var centralStart = offset;
    var centralBytes = concat(central);
    centralStart = offset;

    // ---- End of central directory ----
    var eocd = [];
    eocd.push(u32(0x06054b50));
    eocd.push(u16(0));                       // disco
    eocd.push(u16(0));                       // disco inicio central
    eocd.push(u16(this.files.length));       // entradas en este disco
    eocd.push(u16(this.files.length));       // entradas totales
    eocd.push(u32(centralBytes.length));     // tam central dir
    eocd.push(u32(centralStart));            // offset central dir
    eocd.push(u16(0));                       // comentario
    var eocdBytes = concat(eocd);

    parts.push(centralBytes);
    parts.push(eocdBytes);

    return new Blob(parts, { type: "application/zip" });
  };

  function concat(arrs) {
    var total = 0, i;
    for (i = 0; i < arrs.length; i++) total += arrs[i].length;
    var out = new Uint8Array(total);
    var pos = 0;
    for (i = 0; i < arrs.length; i++) { out.set(arrs[i], pos); pos += arrs[i].length; }
    return out;
  }

  global.ZipWriter = ZipWriter;
})(window);
