// Guarda la app (y el editor de 32 MB) en el móvil para que cargue rápido y sin conexión.
const CACHE = 'vloglab-v4';
const ASSETS = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'vendor/ffmpeg/index.js', 'vendor/ffmpeg/classes.js', 'vendor/ffmpeg/worker.js', 'vendor/ffmpeg/const.js',
  'vendor/ffmpeg/errors.js', 'vendor/ffmpeg/utils.js', 'vendor/ffmpeg/types.js', 'vendor/ffmpeg/empty.mjs',
  'vendor/core/ffmpeg-core.js', 'vendor/core/ffmpeg-core.wasm',
  'fonts/archivo-black-latin-400-normal.woff2', 'fonts/bebas-neue-latin-400-normal.woff2', 'fonts/poppins-latin-500-normal.woff2',
  'fonts/playfair-display-latin-400-italic.woff2', 'fonts/dm-serif-display-latin-400-normal.woff2', 'fonts/dm-serif-display-latin-400-italic.woff2',
  'fonts/dancing-script-latin-600-normal.woff2', 'fonts/special-elite-latin-400-normal.woff2'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  const isCode = /\.(html|js|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/');
  if (isCode && !url.pathname.includes('/vendor/')) {
    // Código de la app: primero internet (para recibir mejoras), si no hay, la copia guardada.
    e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
  } else {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
  }
});
