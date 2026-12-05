// Vuoto di proposito: niente cache, la rete serve sempre la versione nuova.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("fetch", () => {});
