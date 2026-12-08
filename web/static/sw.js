// Minimal service worker for CribList.
//
// Offline resilience lives in the app: task writes are parked in the
// `criblist.outbox` localStorage queue and replayed on reconnect, so the
// service worker does not need to cache API responses (doing so would serve
// stale lists). It exists so the app's registration resolves and the PWA can
// install; the fetch handler is a pass-through.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {
	// No respondWith: fall through to the network.
});
