/**
 * Service worker, kept minimal on purpose: no fetch handler, so every request goes to the network.
 *
 * Updates never swap the app out from under a player. A new worker installs and waits; the page shows
 * "New version available" and only sends SKIP_WAITING when the player taps Reload. (Earlier versions called
 * skipWaiting on install and navigated every open tab, which could reload a player in the middle of a game.)
 */

self.addEventListener('install', () => {
  // Deliberately no skipWaiting() here: the new version waits for the player's Reload.
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Remove caches from older versions of this worker; there is no runtime cache to keep.
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
      await clients.claim();
    })()
  );
});
