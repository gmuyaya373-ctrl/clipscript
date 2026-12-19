// sw.js — vide les anciens caches et prend le contrôle tout de suite (version clipscript-v4).
const CACHE = "clipscript-v4";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

// Aucune page n'est mise en cache : le téléphone charge toujours la dernière version.
self.addEventListener("fetch", () => {});
