/* Service Worker — Captura de Campo
   Cache-first de la propia app para funcionar offline en planta.
   Subir CACHE al cambiar cualquier archivo. */
var CACHE = "captura-campo-v6";
var ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./zip.js",
  "./expertos.json",
  "./manifest.json",
  "./icon.svg"
];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); }));
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) { if (k !== CACHE) return caches.delete(k); }));
    })
  );
  self.clients.claim();
});

self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  e.respondWith(
    caches.match(e.request).then(function (hit) {
      return hit || fetch(e.request).then(function (resp) {
        return resp;
      }).catch(function () { return caches.match("./index.html"); });
    })
  );
});
