// Offline cache for Pocket Jam Station. Bump VERSION when files change.
const VERSION = 'pjs-v2';
const FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './fonts/orbitron-latin-700-normal.woff2',
  './fonts/orbitron-latin-900-normal.woff2',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/main.js',
  './js/state.js',
  './js/storage.js',
  './js/tempo.js',
  './js/wav.js',
  './js/projectfile.js',
  './js/plugins.js',
  './js/audio/engine.js',
  './js/audio/looper.js',
  './js/audio/worklets.js',
  './js/audio/native-engine.js',
  './js/ui/pads.js',
  './js/ui/pad-controls.js',
  './js/ui/master-panel.js',
  './js/ui/menu.js',
  './js/ui/knob.js',
  './js/ui/waveform.js',
  './js/ui/vu-meter.js',
  './plugins/tape-saturator.js',
  './plugins/lofi-crusher.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first (so updates arrive when online), cache as the offline fallback.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
