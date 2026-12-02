const cacheName = "auralis-iris-0.1.0-beta.6";
const home = self.registration.scope;
const files = [
  "styles.css", "app.js", "android.js", "scan.js", "edges.js", "store.js", "pair.js", "export.js", "export-worker.js", "images.js",
  "documents.js", "pdf.js", "pdf-preview.js",
  "iris.svg", "iris-192.png", "iris-512.png", "manifest.webmanifest",
  "vendor/pdf-lib.js", "vendor/qrcode.js", "vendor/jsqr.js", "vendor/fflate.js",
  "vendor/pdfjs/pdf.min.mjs", "vendor/pdfjs/pdf.worker.min.mjs",
  "vendor/pdfjs/decoders/jbig2_nowasm_fallback.js", "vendor/pdfjs/decoders/openjpeg_nowasm_fallback.js"
];
const fontDir = "vendor/pdfjs/standard_fonts/";
for (const family of ["Fixed", "Serif"]) {
  for (const variant of ["", "Bold", "Italic", "BoldItalic"]) files.push(fontDir + "Foxit" + family + variant + ".pfb");
}
files.push(fontDir + "FoxitDingbats.pfb", fontDir + "FoxitSymbol.pfb");
for (const variant of ["Regular", "Bold", "Italic", "BoldItalic"]) files.push(fontDir + "LiberationSans-" + variant + ".ttf");
const urls = new Set([home, ...files.map((file) => new URL(file, home).href)]);
const cMaps = new URL("vendor/pdfjs/cmaps/", home).href;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...urls].map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key.startsWith("auralis-iris-") && key !== cacheName)
    .map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  if (request.mode === "navigate" && (request.url === home || request.url === home + "index.html")) {
    event.respondWith(caches.match(home, { cacheName }).then((hit) => hit || fetch(request)));
  } else if (urls.has(request.url)) {
    event.respondWith(caches.match(request, { cacheName }).then((hit) => hit || fetch(request)));
  } else if (request.url.startsWith(cMaps) && /^[\w-]+\.bcmap$/.test(request.url.slice(cMaps.length))) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      const hit = await cache.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone()).catch(() => {});
      return response;
    })());
  }
});
