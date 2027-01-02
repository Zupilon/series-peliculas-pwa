const CACHE_NAME = 'series-peliculas-pwa-v33';
const APP_SHELL = [
  './',
  'index.html',
  'styles.css?v=33',
  'app.js?v=33',
  'vistas.js?v=33',
  'proximos.js?v=33',
  'vistos.js?v=33',
  'notas.js?v=33',
  'capitulo.js?v=33',
  'persona.js?v=33',
  'cuenta.js?v=33',
  'deslizar.js?v=33',
  'plex-cuenta.js?v=33',
  'manifest.webmanifest',
  'version.json',
  'icons/icon.svg?v=33',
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
