const CACHE_NAME = 'series-peliculas-pwa-v47';
const APP_SHELL = [
  './',
  'index.html',
  'styles.css?v=47',
  'app.js?v=47',
  'vistas.js?v=47',
  'proximos.js?v=47',
  'vistos.js?v=47',
  'notas.js?v=47',
  'capitulo.js?v=47',
  'persona.js?v=47',
  'cuenta.js?v=47',
  'deslizar.js?v=47',
  'plex-cuenta.js?v=47',
  'manifest.webmanifest',
  'version.json',
  'icons/icon.svg?v=47',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(
      // «reload» evita guardar copias antiguas de la caché del navegador.
      APP_SHELL.map((url) => new Request(url, { cache: 'reload' }))
    ))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Las APIs externas (TMDB, Plex, imágenes de TMDB) van siempre a red:
  // nunca se cachean respuestas con datos de cuenta ni tokens.
  if (url.origin !== self.location.origin) return;

  // version.json siempre fresco para poder detectar actualizaciones.
  if (url.pathname.endsWith('/version.json')) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  // Navegación: red primero y, si falla, la copia cacheada (nunca pantalla en blanco).
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((response) => {
          // Solo la portada sustituye a la copia que se usa sin conexión.
          if (response.ok && /\/(index\.html)?$/.test(url.pathname)) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('index.html'))
    );
    return;
  }

  // Resto del app shell: red primero con respaldo en caché.
  event.respondWith(
    fetch(request, { cache: 'no-cache' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
