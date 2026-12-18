// 離線快取：第一次連線開啟後，所有檔案都會存進快取，之後完全離線也能使用。
const CACHE = 'car3d-v2';
const ASSETS = [
  './', './index.html', './css/style.css', './js/app.js', './js/hull.js', './js/mask.js',
  './vendor/three/three.module.js', './vendor/three/addons/controls/OrbitControls.js',
  './vendor/three/addons/exporters/GLTFExporter.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './samples/gc8-blueprint.jpg',
  './js/ai.js', './js/segWorker.js', './vendor/ort/ort.wasm.min.mjs', './vendor/ort/ort-wasm-simd-threaded.mjs',
  './vendor/ort/ort-wasm-simd-threaded.wasm', './models/u2netp.onnx',
  // 精細模型 models/silueta.onnx（44 MB）第一次使用時才下載並快取
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// 快取優先，背景更新（stale-while-revalidate）
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((r) => { if (r.ok && new URL(e.request.url).origin === location.origin) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
