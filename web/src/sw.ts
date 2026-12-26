/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { Store } from './lib/store';
import { dbName, syncTag } from './lib/names';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: { url: string; revision: string | null }[] };

// The whole app is stored on the device, so it opens without a network.
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
const appPage = createHandlerBoundToURL('/index.html');

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Only the app's one page. A login provider can have its own pages on this
  // host, such as /outpost.goauthentik.io/ or /oauth2/.
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(appPage({ request: event.request, url, event } as never));
  }
});

self.addEventListener('install', () => void self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Chrome sends edits made offline once there is a connection, even if the app
// is closed by then. Safari and Firefox do not have this event.
self.addEventListener('sync' as never, (event: ExtendableEvent & { tag: string }) => {
  if (event.tag !== syncTag) return;
  event.waitUntil(
    (async () => {
      const store = new Store(dbName);
      try {
        // Failing makes the browser try again later.
        if ((await store.sync()) === 'offline') throw new Error('still offline');
      } finally {
        store.close();
      }
    })(),
  );
});
