'use strict';

const CACHE_NAME = 'hiasen-hof-v10';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/app.js',
  '/pricing.js',
  '/price-editor.js',
  '/settings-editor.js',
  '/styles.css',
  '/manifest.json',
  '/assets/HiasenHofLogo.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // API requests always go to network
  if (event.request.url.includes('/api/')) {
    return event.respondWith(fetch(event.request));
  }
  // Nur GET cachen
  if (event.request.method !== 'GET') return;
  // Statische Dateien: Network-first (neue Versionen sofort), Cache nur offline
  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
