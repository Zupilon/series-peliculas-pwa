'use strict';

/* Visto y No Visto v52
   PWA sin compilación: TMDB como catálogo y Plex como biblioteca propia.
   TMDB se consulta a través de la función central tmdb-proxy de Supabase,
   así nadie tiene que pegar su propio token. La lista y el progreso se
   sincronizan con la cuenta (cuenta.js), y el enlace con Plex también,
   cifrado (plex-cuenta.js). */

const APP_VERSION = 'v52';
const APP_VERSION_NUMBER = 52;

/* El scroll vive en #view (carcasa v41), no en la ventana. */
function getScrollY() { const v = document.getElementById('view'); return v ? v.scrollTop : 0; }
function setScrollY(y) { const v = document.getElementById('view'); if (v) v.scrollTop = y; }

// Sin zoom (pedido por Alvaro): bloquea el pellizco y el doble toque que
// amplían en iOS, sin interferir con botones ni con el scroll.
(function bloquearZoom() {
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (tipo) {
    document.addEventListener(tipo, function (e) { e.preventDefault(); }, { passive: false });
  });
  // Pellizco con dos dedos donde no hay eventos de gesto (Android/Chrome).
  document.addEventListener('touchmove', function (e) {
    if (e.touches && e.touches.length > 1) e.preventDefault();
  }, { passive: false });
  // Doble toque que amplía: solo se frena si el segundo toque cae muy
  // seguido del primero; los toques normales en botones no se tocan.
  var ultimoToque = 0;
  document.addEventListener('touchend', function (e) {
    var ahora = Date.now();
    // En botones no hay zoom (touch-action: manipulation): frenar ahí se
    // comería los toques rápidos seguidos.
    var boton = e.target.closest && e.target.closest('button, a, input, select, textarea, label, summary');
    if (ahora - ultimoToque <= 300 && !boton) e.preventDefault();
    ultimoToque = ahora;
  }, { passive: false });
})();
// Función central que habla con TMDB. La clave de abajo es la publicable de
// Supabase (pública, pensada para ir en la app); el token de TMDB es un
// secreto del servidor y nunca llega al navegador.
const TMDB_PROXY = 'https://vibnnllkctaawmhtnotf.supabase.co/functions/v1/tmdb-proxy';
const TMDB_PROXY_KEY = 'sb_publishable_cXRD3Ku1sEnfqYfUDIScdQ_DK7GMKEr';
const TMDB_IMG = 'https://image.tmdb.org/t/p/';
const PLEX_TV = 'https://plex.tv';

const LS = {
  library: 'sp_library',
  watched: 'sp_watched_episodes',
  plex: 'sp_plex',
  plexEpisodes: 'sp_plex_episodes',
  plexChecked: 'sp_plex_checked_2',
  posters: 'sp_posters',
  dismissed: 'sp_descartados',
  dismissedUpdate: 'sp_dismissed_update'
};

const STATUS_LABELS = {
  want: 'Quiero verla',
  watching: 'Viendo',
  watched: 'Vista'
};

const state = {
  view: 'series',
  detail: null, // { type, id, data, season, episodes, plexEpisodes }
  searchType: 'all',
  trail: [],
  person: null,
  category: '',
  searchQuery: '',
  homeCache: null,
  plexPinTimer: null,
  plexPendingServers: null,
  swRegistration: null,
  updateVersion: null
};

/* ---------------- Utilidades ---------------- */

const $ = (selector, root) => (root || document).querySelector(selector);
const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    return fallback;
  }
}

// Para leer muchas veces seguidas lo mismo sin volver a interpretarlo. Lo que
// devuelve es compartido: no se puede modificar.
const sharedValues = {};
function readShared(key, fallback) {
  const saved = sharedValues[key];
  if (saved && saved.fresh) return saved.value === null ? fallback : saved.value;
  let raw = null;
  try { raw = localStorage.getItem(key); } catch (err) { /* sin almacenamiento */ }
  if (!saved || saved.raw !== raw) {
    let value = null;
    try { value = raw ? JSON.parse(raw) : null; } catch (err) { /* dato dañado */ }
    sharedValues[key] = { raw: raw, value: value };
  }
  // Durante la misma tarea no hace falta ni volver a mirarlo.
  sharedValues[key].fresh = true;
  setTimeout(() => { if (sharedValues[key]) sharedValues[key].fresh = false; }, 0);
  return sharedValues[key].value === null ? fallback : sharedValues[key].value;
}

function forgetShared(key) {
  if (sharedValues[key]) sharedValues[key].fresh = false;
}

function writeJSON(key, value) {
  forgetShared(key);
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    toast('No se pudo guardar en este navegador (almacenamiento lleno o bloqueado).');
  }
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}

function yearOf(dateString) {
  if (!dateString) return '';
  const year = String(dateString).slice(0, 4);
  return /^\d{4}$/.test(year) ? year : '';
}

function formatDate(dateString) {
  if (!dateString) return '';
  const date = new Date(dateString + (String(dateString).length === 10 ? 'T12:00:00' : ''));
  if (Number.isNaN(date.getTime())) return String(dateString);
  return date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDateTime(timestamp) {
  if (!timestamp) return 'nunca';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'nunca';
  return date.toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^(the|a|an|el|la|los|las|un|una)\s+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function imgUrl(path, size) {
  return path ? TMDB_IMG + (size || 'w500') + path : '';
}

function itemTitle(item) {
  return item.title || item.name || item.original_title || item.original_name || 'Sin título';
}

function itemYear(item) {
  return yearOf(item.release_date || item.first_air_date || item.year);
}

function itemType(item) {
  if (item.media_type === 'tv' || item.media_type === 'movie') return item.media_type;
  if (item.type === 'tv' || item.type === 'movie') return item.type;
  return item.first_air_date || item.name ? 'tv' : 'movie';
}

function typeLabel(type) {
  return type === 'tv' ? 'Serie' : 'Película';
}

function ratingText(item) {
  const rating = Number(item.vote_average || 0);
  return rating > 0 ? '★ ' + rating.toFixed(1) : 'Sin nota';
}

function loadingHTML(text) {
  return '<div class="loading"><div class="spinner"></div>' + esc(text || 'Cargando…') + '</div>';
}

function errorHTML(message, retryAction) {
  return '<div class="error-box"><strong>Algo ha fallado.</strong><p>' + esc(message) + '</p>' +
    (retryAction ? '<button class="btn secondary small-btn" type="button" data-action="' + esc(retryAction) + '">Reintentar</button>' : '') +
    '</div>';
}

/* ---------------- Datos propios (localStorage) ---------------- */

function getLibrary() {
  return readJSON(LS.library, {});
}

function saveLibrary(library) {
  noteChanges(flattenData(getLibrary(), {}), flattenData(library, {}));
  writeJSON(LS.library, library);
}

function libraryKey(type, id) {
  return type + ':' + id;
}

function getLibraryEntry(type, id) {
  return readShared(LS.library, {})[libraryKey(type, id)] || null;
}

function upsertLibraryEntry(type, item, changes) {
  const library = getLibrary();
  const key = libraryKey(type, item.id);
  const previous = library[key] || {};
  if (changes && changes.status === 'watched' && previous.status !== 'watched') changes = Object.assign({ watchedAt: Date.now() }, changes);
  library[key] = Object.assign({}, previous, {
    type: type,
    id: item.id,
    title: itemTitle(item),
    poster: item.poster_path || item.poster || previous.poster || '',
    year: itemYear(item) || previous.year || '',
    status: previous.status || 'want',
    favorite: Boolean(previous.favorite),
    addedAt: previous.addedAt || Date.now()
  }, changes || {}, { updatedAt: Date.now() });
  saveLibrary(library);
  return library[key];
}

function removeLibraryEntry(type, id) {
  const library = getLibrary();
  delete library[libraryKey(type, id)];
  saveLibrary(library);
}

/* Descartados en Descubrir: no vuelven a salir en destacados.
   Se guardan en el aparato y se sincronizan con la cuenta (cuenta.js). */
function getDismissed() {
  return readJSON(LS.dismissed, {});
}

function isDismissed(type, id) {
  return Boolean(readShared(LS.dismissed, {})[libraryKey(type, id)]);
}

function dismissTitle(type, id) {
  const before = getDismissed();
  const after = Object.assign({}, before);
  after[libraryKey(type, id)] = Date.now();
  noteChanges(flattenData({}, {}, before), flattenData({}, {}, after));
  writeJSON(LS.dismissed, after);
}

function getWatched() {
  return readJSON(LS.watched, {});
}

function saveWatched(watched) {
  noteChanges(flattenData({}, getWatched()), flattenData({}, watched));
  writeJSON(LS.watched, watched);
}

function episodeKey(season, episode) {
  return season + ':' + episode;
}

function isEpisodeWatched(showId, season, episode) {
  const watched = readShared(LS.watched, {});
  const show = watched[libraryKey('tv', showId)] || {};
  return Boolean(show[episodeKey(season, episode)]);
}

function setEpisodeWatched(showId, season, episode, watchedFlag) {
  const watched = getWatched();
  const key = libraryKey('tv', showId);
  if (!watched[key]) watched[key] = {};
  if (watchedFlag) watched[key][episodeKey(season, episode)] = Date.now();
  else delete watched[key][episodeKey(season, episode)];
  saveWatched(watched);
}

function watchedCountForShow(showId) {
  const watched = readShared(LS.watched, {});
  return Object.keys(watched[libraryKey('tv', showId)] || {}).length;
}

/* ---------------- TMDB ---------------- */

async function tmdbFetch(path, params) {
  const url = new URL(TMDB_PROXY);
  url.searchParams.set('path', path);
  const query = Object.assign({ language: 'es-ES' }, params || {});
  Object.keys(query).forEach((key) => {
    if (query[key] !== undefined && query[key] !== null && query[key] !== '') {
      url.searchParams.set(key, query[key]);
    }
  });
  let response;
  try {
    response = await fetch(url.toString(), {
      headers: { accept: 'application/json', apikey: TMDB_PROXY_KEY }
    });
  } catch (err) {
    const networkError = new Error('Sin conexión con el catálogo. Comprueba tu conexión a internet y reinténtalo.');
    networkError.code = 'NETWORK';
    throw networkError;
  }
  let data = null;
  try { data = await response.json(); } catch (err) { /* respuesta sin JSON */ }
  if (!response.ok) {
    const message = (data && data.mensaje) ||
      (response.status === 429
        ? 'TMDB ha limitado las peticiones por un momento. Espera unos segundos y reinténtalo.'
        : 'El catálogo respondió con error ' + response.status + '. Reinténtalo en unos segundos.');
    const err = new Error(message);
    err.code = (data && data.codigo) || ('HTTP_' + response.status);
    throw err;
  }
  return data;
}

/* ---------------- Plex ---------------- */

function defaultPlexState() {
  return {
    clientId: '',
    accountToken: '',
    server: null, // { name, machineId, uri, accessToken }
    sections: [], // { key, type, title, selected }
    cache: [],
    continueWatching: [],
    lastSync: 0,
    lastAutoSyncAttempt: 0,
    importWatched: true,
    writeBack: false,
    hidden: {} // títulos que el usuario ha dicho que no tiene
  };
}

function getPlex() {
  return Object.assign(defaultPlexState(), readJSON(LS.plex, {}));
}

function savePlex(plex) {
  writeJSON(LS.plex, plex);
  schedulePlexLinkSave();
}

function plexClientId() {
  const plex = getPlex();
  if (!plex.clientId) {
    plex.clientId = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'seriesapp-' + Date.now() + '-' + Math.random().toString(16).slice(2);
    savePlex(plex);
  }
  return plex.clientId;
}

function plexHeaders(token) {
  const headers = {
    accept: 'application/json',
    'X-Plex-Client-Identifier': plexClientId(),
    'X-Plex-Product': 'Visto y No Visto',
    'X-Plex-Version': APP_VERSION,
    'X-Plex-Platform': 'Web',
    'X-Plex-Device-Name': 'Visto y No Visto PWA'
  };
  if (token) headers['X-Plex-Token'] = token;
  return headers;
}

function isPrivateHost(hostname) {
  return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname || '');
}

function plexConnectionHint(uri) {
  try {
    const url = new URL(uri);
    if (window.location.protocol === 'https:' && url.protocol === 'http:' && isPrivateHost(url.hostname)) {
      return 'El navegador bloquea llamar desde esta página HTTPS a una dirección local HTTP (' + url.host + '). Usa la conexión plex.direct (botón «Conectar con Plex»), o abre la app estando en casa o conectado por tu VPN. No abras el puerto 32400 a internet.';
    }
  } catch (err) { /* uri no válida: lo trata el llamante */ }
  return '';
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 9000);
  try {
    return await fetch(url, Object.assign({}, options || {}, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

// Chrome y Edge piden permiso para que una web hable con aparatos de la red local.
// 'granted', 'prompt', 'denied' o '' si el navegador no lo usa.
async function localNetworkPermission() {
  if (!navigator.permissions || !navigator.permissions.query) return null;
  for (const name of ['local-network', 'local-network-access']) {
    try { return await navigator.permissions.query({ name: name }); } catch (err) { /* no lo conoce */ }
  }
  return null;
}

function isLocalPlexAddress(uri) {
  return /^https?:\/\/(10|127|192[.-]168|172[.-](1[6-9]|2\d|3[01]))[.-]/.test(uri || '');
}

const LOCAL_NETWORK_BLOCKED = 'El navegador no deja que la app entre en tu red local, donde está tu servidor Plex. ' +
  'Pulsa el icono que hay a la izquierda de la dirección de la página, abre los permisos del sitio, pon «Red local» (o «Acceso a la red local») en Permitir y recarga.';

async function plexFetch(uri, path, token, options) {
  const base = String(uri || '').replace(/\/+$/, '');
  const opts = options || {};
  let response;
  // Mientras el permiso esté sin responder, la petición espera a que se conteste.
  const permission = isLocalPlexAddress(base) ? await localNetworkPermission() : null;
  const waiting = permission && permission.state === 'prompt';
  try {
    response = await fetchWithTimeout(base + path, {
      method: opts.method || 'GET',
      headers: plexHeaders(token)
    }, waiting ? 30000 : opts.timeoutMs || 12000);
  } catch (err) {
    const hint = plexConnectionHint(base);
    const error = new Error(hint || 'No se pudo contactar con tu servidor Plex. Comprueba que está encendido, que la dirección es correcta y que estás en casa o conectado por tu VPN.');
    error.code = 'PLEX_UNREACHABLE';
    throw error;
  }
  if (response.status === 401 || response.status === 403) {
    const error = new Error('Plex rechazó la autenticación (error ' + response.status + '). El token puede haber caducado: desconecta Plex y vuelve a conectar con el código.');
    error.code = 'PLEX_UNAUTHORIZED';
    throw error;
  }
  if (!response.ok) {
    const error = new Error('Tu servidor Plex respondió con error ' + response.status + ' al pedir ' + path + '.');
    error.code = 'PLEX_HTTP_' + response.status;
    throw error;
  }
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    return {};
  }
}

async function plexTvFetch(path, token, method) {
  let response;
  try {
    response = await fetchWithTimeout(PLEX_TV + path, {
      method: method || 'GET',
      headers: plexHeaders(token)
    }, 15000);
  } catch (err) {
    const error = new Error('Sin conexión con plex.tv. Comprueba tu conexión a internet y reinténtalo.');
    error.code = 'PLEX_TV_NETWORK';
    throw error;
  }
  if (response.status === 401 || response.status === 403) {
    const error = new Error('plex.tv rechazó la autenticación (error ' + response.status + '). Vuelve a conectar con un código nuevo.');
    error.code = 'PLEX_UNAUTHORIZED';
    throw error;
  }
  if (!response.ok) {
    const error = new Error('plex.tv respondió con error ' + response.status + '. Reinténtalo en unos segundos.');
    error.code = 'PLEX_TV_HTTP_' + response.status;
    throw error;
  }
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    return {};
  }
}

function plexMetadataArray(payload) {
  const container = (payload && payload.MediaContainer) || {};
  const metadata = container.Metadata || [];
  return Array.isArray(metadata) ? metadata : [metadata];
}

function parsePlexGuids(item) {
  const guids = {};
  const list = [];
  if (Array.isArray(item.Guid)) list.push.apply(list, item.Guid);
  if (item.guid) list.push({ id: item.guid });
  list.forEach((entry) => {
    const id = String((entry && entry.id) || entry || '');
    const match = id.match(/^(tmdb|tvdb|imdb):\/\/(.+)$/i);
    if (match) guids[match[1].toLowerCase()] = match[2];
  });
  return guids;
}

const PLEX_CACHE_VERSION = 4;
const PLEX_MIN_MOVIE_MS = 10 * 60 * 1000;

// Fichas de Plex que no son el título de verdad: en la papelera, sin archivo,
// series sin episodios o vídeos tan cortos que son un tráiler.
function plexItemIsReal(item, type) {
  if (item.deletedAt) return false;
  if (type === 'tv') return item.leafCount === undefined || Number(item.leafCount) > 0;
  if (Array.isArray(item.Media) && !item.Media.length) return false;
  const duration = Number(item.duration) || 0;
  return !duration || duration >= PLEX_MIN_MOVIE_MS;
}

function plexItemFile(item) {
  const part = (((item.Media || [])[0] || {}).Part || [])[0] || {};
  return String(part.file || '');
}

/* Plex a veces confunde una película antigua con otra nueva de nombre
   parecido. Se nota porque el archivo estaba en el servidor antes del estreno
   o porque su nombre lleva otro año. Devuelve el motivo, o '' si cuadra. */
function plexMismatch(item) {
  const premiere = Date.parse(item.originallyAvailableAt || '');
  const added = Number(item.addedAt) * 1000;
  if (premiere && added && added < premiere - 60 * 24 * 60 * 60 * 1000) {
    return 'está en tu servidor desde el ' + formatDate(new Date(added).toISOString().slice(0, 10)) +
      ', antes de que se estrenara este título';
  }
  const year = Number(item.year);
  const path = plexItemFile(item).split(/[\\/]/).slice(-2).join(' ');
  if (!year || !path) return '';
  const inTitle = (String(item.title || '') + ' ' + String(item.originalTitle || '')).match(/\d{4}/g) || [];
  const years = (path.match(/(?:^|\D)((?:19|20)\d{2})(?=\D|$)/g) || [])
    .map((text) => text.slice(-4)).filter((text) => !inTitle.includes(text));
  return years.length && !years.some((text) => Math.abs(Number(text) - year) <= 1)
    ? 'su archivo lleva el año ' + years[0] : '';
}

let plexIndexMemo = null;
function plexCacheIndex() {
  const plex = readShared(LS.plex, {});
  if (plexIndexMemo && plexIndexMemo.cache === plex.cache) return plexIndexMemo.index;
  const byTmdb = {};
  const byTitleYear = {};
  (plex.cache || []).forEach((item) => {
    if (item.guids && item.guids.tmdb) byTmdb[item.type + ':' + item.guids.tmdb] = item;
    byTitleYear[item.type + ':' + normalizeTitle(item.title) + ':' + (item.year || '')] = item;
  });
  plexIndexMemo = { cache: plex.cache, index: { byTmdb: byTmdb, byTitleYear: byTitleYear } };
  return plexIndexMemo.index;
}

function findPlexMatch(type, tmdbId, title, year) {
  // hidden: true = «no la tengo»; false = «sí la tengo», aunque parezca otra.
  const said = (readShared(LS.plex, {}).hidden || {})[type + ':' + tmdbId];
  if (said) return null;
  const match = findPlexCandidate(type, tmdbId, title, year);
  if (!match || said === false) return match;
  if (match.item.suspect) return null;
  if (type !== 'movie') return match;
  const checked = readShared(LS.plexChecked, {})[match.item.ratingKey];
  return checked && !checked.ok ? null : match;
}

function findPlexCandidate(type, tmdbId, title, year) {
  const index = plexCacheIndex();
  const exact = index.byTmdb[type + ':' + tmdbId];
  // Mismo identificador pero años muy distintos: Plex la tiene mal identificada.
  const gap = exact && type === 'movie' && exact.year && year ? Math.abs(Number(exact.year) - Number(year)) : 0;
  if (exact && gap > 1) return null;
  if (exact) return { item: exact, approximate: false };
  const normalized = normalizeTitle(title);
  const years = [String(year || ''), String(Number(year) - 1 || ''), String(Number(year) + 1 || ''), ''];
  for (let i = 0; i < years.length; i++) {
    const candidate = index.byTitleYear[type + ':' + normalized + ':' + years[i]];
    if (candidate) return { item: candidate, approximate: true };
  }
  return null;
}

function plexBadgeHTML(type, tmdbId, title, year) {
  const plex = readShared(LS.plex, {});
  if (!plex.server || !(plex.cache || []).length) return '';
  return findPlexMatch(type, tmdbId, title, year)
    ? '<span class="badge plex" title="Está en tu biblioteca de Plex">PLEX</span>'
    : '';
}

async function plexMarkWatched(ratingKey, watchedFlag) {
  const plex = getPlex();
  if (!plex.server || !ratingKey) return;
  const action = watchedFlag ? 'scrobble' : 'unscrobble';
  await plexFetch(
    plex.server.uri,
    '/:/' + action + '?identifier=com.plexapp.plugins.library&key=' + encodeURIComponent(ratingKey),
    plex.server.accessToken,
    { method: 'PUT' }
  );
}

async function maybeWriteBackToPlex(match, ratingKey, watchedFlag) {
  const plex = getPlex();
  if (!plex.writeBack || !plex.server || !match || match.approximate || !ratingKey) return;
  try {
    await plexMarkWatched(ratingKey, watchedFlag);
  } catch (err) {
    toast('Se guardó en Visto y No Visto, pero Plex no aceptó el cambio: ' + err.message);
  }
}

function sortPlexConnections(connections) {
  function score(connection) {
    let value = 0;
    if (connection.local) value += 40;
    if (connection.protocol === 'https') value += 30;
    if (connection.relay) value -= 60;
    if (connection.IPv6) value -= 5;
    return value;
  }
  return (connections || []).slice().sort((a, b) => score(b) - score(a));
}

async function connectPlexServer(serverCandidate) {
  const connections = sortPlexConnections(serverCandidate.connections);
  let lastError = null;
  for (let i = 0; i < connections.length; i++) {
    const uri = connections[i].uri;
    try {
      const identity = await plexFetch(uri, '/identity', serverCandidate.accessToken, { timeoutMs: 7000 });
      const container = identity.MediaContainer || {};
      const plex = getPlex();
      plex.server = {
        name: serverCandidate.name || container.friendlyName || 'Plex',
        machineId: serverCandidate.machineId || container.machineIdentifier || '',
        uri: uri,
        accessToken: serverCandidate.accessToken,
        // Todas las direcciones conocidas (local, remota, relay) para poder
        // reconectar fuera de casa si la uri guardada deja de responder.
        connections: connections.map((connection) => ({
          uri: connection.uri,
          protocol: connection.protocol || '',
          local: Boolean(connection.local),
          relay: Boolean(connection.relay),
          IPv6: Boolean(connection.IPv6)
        }))
      };
      savePlex(plex);
      await loadPlexSections();
      return plex.server;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('No se pudo conectar con ese servidor Plex por ninguna de sus direcciones.');
}

// Vuelve a pedir a plex.tv las direcciones del servidor guardado (casando
// por machineId) y las deja guardadas. Si plex.tv no responde, se quedan
// las que ya hubiera. Nunca pide código nuevo: usa el accountToken guardado.
async function refreshPlexConnections() {
  const plex = getPlex();
  if (!plex.server || !plex.accountToken) return (plex.server && plex.server.connections) || [];
  try {
    const resources = await plexTvFetch('/api/v2/resources?includeHttps=1&includeRelay=1', plex.accountToken);
    const servers = (Array.isArray(resources) ? resources : [])
      .filter((resource) => String(resource.provides || '').split(',').includes('server'));
    const match = servers.find((resource) => resource.clientIdentifier &&
      resource.clientIdentifier === plex.server.machineId) ||
      (servers.length === 1 ? servers[0] : null);
    if (match && Array.isArray(match.connections) && match.connections.length) {
      const updated = getPlex();
      if (updated.server) {
        updated.server.connections = sortPlexConnections(match.connections).map((connection) => ({
          uri: connection.uri,
          protocol: connection.protocol || '',
          local: Boolean(connection.local),
          relay: Boolean(connection.relay),
          IPv6: Boolean(connection.IPv6)
        }));
        if (match.accessToken) updated.server.accessToken = match.accessToken;
        savePlex(updated);
        return updated.server.connections;
      }
    }
  } catch (err) { /* sin plex.tv: se usan las conexiones guardadas */ }
  const current = getPlex();
  return (current.server && current.server.connections) || [];
}

// Comprueba que la uri guardada responde; si no (p. ej. fuera de casa la
// dirección local no llega), prueba las demás conexiones conocidas en
// orden local https, remota https y relay al final, re-pidiéndolas antes a
// plex.tv. Si una funciona, queda como uri guardada. Así la sincronización
// también funciona fuera de casa si el servidor tiene acceso remoto o
// relay activado, sin abrir ningún puerto.
async function ensurePlexReachable() {
  const plex = getPlex();
  if (!plex.server) throw new Error('Plex no está conectado.');
  try {
    await plexFetch(plex.server.uri, '/identity', plex.server.accessToken, { timeoutMs: 6000 });
    return plex.server.uri;
  } catch (err) {
    if (err.code === 'PLEX_UNAUTHORIZED') throw err;
  }
  const connections = sortPlexConnections(await refreshPlexConnections());
  let lastError = null;
  for (let i = 0; i < connections.length; i++) {
    const connection = connections[i];
    if (!connection.uri || connection.uri === plex.server.uri) continue;
    try {
      await plexFetch(connection.uri, '/identity', getPlex().server.accessToken,
        { timeoutMs: connection.relay ? 15000 : 7000 });
      const updated = getPlex();
      updated.server.uri = connection.uri;
      savePlex(updated);
      return connection.uri;
    } catch (err) {
      if (err.code === 'PLEX_UNAUTHORIZED') throw err;
      lastError = err;
    }
  }
  const permission = await localNetworkPermission();
  if (permission && permission.state === 'denied' && connections.concat({ uri: plex.server.uri }).some((item) => isLocalPlexAddress(item.uri))) {
    throw new Error(LOCAL_NETWORK_BLOCKED);
  }
  throw lastError || new Error('No se pudo contactar con tu servidor Plex por ninguna de sus direcciones (local, remota ni relay). Comprueba que está encendido y que tiene el acceso remoto activado si estás fuera de casa.');
}

async function loadPlexSections() {
  const plex = getPlex();
  if (!plex.server) return [];
  const payload = await plexFetch(plex.server.uri, '/library/sections', plex.server.accessToken);
  const directories = ((payload.MediaContainer || {}).Directory) || [];
  const previous = {};
  (plex.sections || []).forEach((section) => { previous[section.key] = section.selected; });
  plex.sections = directories
    .filter((section) => section.type === 'show' || section.type === 'movie')
    .map((section) => ({
      key: String(section.key),
      type: section.type,
      title: section.title || section.type,
      selected: previous[String(section.key)] !== undefined ? previous[String(section.key)] : true
    }));
  savePlex(plex);
  return plex.sections;
}

async function syncPlex(onProgress) {
  const plex = getPlex();
  if (!plex.server) throw new Error('Plex no está conectado.');
  await ensurePlexReachable();
  if (!getPlex().sections.length) await loadPlexSections();
  const refreshed = getPlex();
  const selected = refreshed.sections.filter((section) => section.selected);
  if (!selected.length) throw new Error('Elige al menos una biblioteca de series o películas para sincronizar.');

  const cache = [];
  for (let i = 0; i < selected.length; i++) {
    const section = selected[i];
    if (onProgress) onProgress('Leyendo biblioteca «' + section.title + '»…');
    const payload = await plexFetch(
      refreshed.server.uri,
      '/library/sections/' + encodeURIComponent(section.key) + '/all?includeGuids=1',
      refreshed.server.accessToken,
      { timeoutMs: 30000 }
    );
    plexMetadataArray(payload).forEach((item) => {
      if (!plexItemIsReal(item, section.type === 'show' ? 'tv' : 'movie')) return;
      cache.push({
        ratingKey: String(item.ratingKey),
        type: section.type === 'show' ? 'tv' : 'movie',
        plexType: item.type || section.type,
        title: item.title || '',
        year: item.year ? String(item.year) : '',
        thumb: item.thumb || '',
        art: item.art || '',
        childCount: item.childCount || 0,
        leafCount: item.leafCount || 0,
        viewedLeafCount: item.viewedLeafCount || 0,
        viewCount: item.viewCount || 0,
        lastViewedAt: item.lastViewedAt || 0,
        guids: parsePlexGuids(item),
        suspect: plexMismatch(item),
        file: plexMismatch(item) ? plexItemFile(item).split(/[\\/]/).pop() : undefined,
        sectionKey: section.key
      });
    });
  }

  let continueWatching = [];
  try {
    const hub = await plexFetch(refreshed.server.uri, '/hubs/continueWatching/items', refreshed.server.accessToken, { timeoutMs: 10000 });
    continueWatching = plexMetadataArray(hub).slice(0, 20).map((item) => ({
      ratingKey: String(item.ratingKey),
      type: item.type === 'episode' || item.type === 'show' ? 'tv' : 'movie',
      title: item.grandparentTitle || item.title || '',
      episodeTitle: item.type === 'episode' ? item.title : '',
      season: item.parentIndex || null,
      episode: item.index || null,
      thumb: item.grandparentThumb || item.thumb || '',
      viewOffset: item.viewOffset || 0,
      duration: item.duration || 0,
      // De un capítulo, Plex da los números del capítulo; hacen falta los de su serie.
      guids: item.type === 'episode'
        ? (cache.find((show) => show.ratingKey === String(item.grandparentRatingKey)) || {}).guids || {}
        : parsePlexGuids(item)
    }));
  } catch (err) {
    continueWatching = [];
  }

  const updated = getPlex();
  updated.cache = cache;
  updated.continueWatching = continueWatching;
  updated.cacheVersion = PLEX_CACHE_VERSION;
  updated.lastSync = Date.now();
  savePlex(updated);

  if (updated.importWatched) {
    await importPlexWatched(cache, onProgress);
  }
  return cache;
}

// Una sola sincronización de Plex cada vez, sea manual o automática: si ya
// hay una en marcha, quien pida otra espera a esa misma.
let plexSyncPromise = null;
function syncPlexOnce(onProgress) {
  if (!plexSyncPromise) {
    const remember = (message) => {
      const plex = getPlex();
      if (!plex.server || (plex.lastError || '') === message) return;
      plex.lastError = message;
      savePlex(plex);
    };
    plexSyncPromise = syncPlex(onProgress)
      .then((cache) => { remember(''); return cache; }, (err) => { remember(err.message); throw err; })
      .finally(() => { plexSyncPromise = null; });
  }
  return plexSyncPromise;
}

const PLEX_AUTO_SYNC_MS = 60 * 60 * 1000; // cada hora
const PLEX_AUTO_RETRY_MS = 10 * 60 * 1000; // si falla, no reintentar antes de 10 min

// Sincronización automática silenciosa: con la app abierta y visible, si la
// última sincronización fue hace más de 1 hora. Sin toasts ni errores: si
// no llega al servidor (fuera de casa sin acceso remoto ni relay, por
// ejemplo), se espera al siguiente intento sin molestar.
let plexAutoCheckAt = 0;
async function maybeAutoSyncPlex() {
  if (document.hidden || plexSyncPromise) return;
  // render() también llama aquí (para sincronizar al entrar); no evaluar
  // más de una vez por minuto.
  if (Date.now() - plexAutoCheckAt < 60 * 1000) return;
  plexAutoCheckAt = Date.now();
  if (typeof needsAuth === 'function' && needsAuth()) return;
  const plex = getPlex();
  if (!plex.server) return;
  const now = Date.now();
  if (plex.cacheVersion === PLEX_CACHE_VERSION && now - (plex.lastSync || 0) < PLEX_AUTO_SYNC_MS) return;
  if (now - (plex.lastAutoSyncAttempt || 0) < PLEX_AUTO_RETRY_MS) return;
  plex.lastAutoSyncAttempt = now;
  savePlex(plex);
  try {
    await syncPlexOnce();
    state.homeCache = null;
    if (state.view === 'settings') refreshPlexSettings();
  } catch (err) { // sin avisos: el motivo queda en Ajustes
    if (state.view === 'settings') refreshPlexSettings();
  }
}

function startPlexAutoSync() {
  // En cuanto se da el permiso, se sincroniza sin tener que recargar.
  localNetworkPermission().then((permission) => {
    if (!permission) return;
    permission.addEventListener('change', () => {
      if (permission.state !== 'granted' || !getPlex().server) return;
      syncPlexOnce().catch(() => {}).then(() => { if (state.view === 'settings') refreshPlexSettings(); });
    });
  });
  maybeAutoSyncPlex();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) maybeAutoSyncPlex();
  });
  setInterval(maybeAutoSyncPlex, 5 * 60 * 1000);
}

async function importPlexWatched(cache, onProgress) {
  const library = getLibrary();
  const watched = getWatched();
  const showsToFetch = [];

  cache.forEach((item) => {
    const tmdbId = item.guids && item.guids.tmdb;
    if (!tmdbId) return;
    const key = libraryKey(item.type, tmdbId);
    // Lo visto sería de la otra película, no de esta.
    if (item.suspect && (getPlex().hidden || {})[key] !== false) return;
    if (item.type === 'movie' && item.viewCount > 0) {
      const previous = library[key] || {};
      library[key] = Object.assign({}, previous, {
        type: 'movie',
        id: Number(tmdbId),
        title: previous.title || item.title,
        poster: previous.poster || '',
        year: previous.year || item.year,
        status: 'watched',
        favorite: Boolean(previous.favorite),
        addedAt: previous.addedAt || Date.now(),
        updatedAt: previous.status === 'watched' ? previous.updatedAt || Date.now() : Date.now()
      });
    }
    if (item.type === 'tv' && item.viewedLeafCount > 0) {
      showsToFetch.push(item);
      const previous = library[key] || {};
      const finished = item.leafCount > 0 && item.viewedLeafCount >= item.leafCount;
      library[key] = Object.assign({}, previous, {
        type: 'tv',
        id: Number(tmdbId),
        title: previous.title || item.title,
        poster: previous.poster || '',
        year: previous.year || item.year,
        status: previous.status === 'watched' || finished ? 'watched' : 'watching',
        favorite: Boolean(previous.favorite),
        addedAt: previous.addedAt || Date.now(),
        updatedAt: previous.status === (previous.status === 'watched' || finished ? 'watched' : 'watching') ? previous.updatedAt || Date.now() : Date.now()
      });
    }
  });
  saveLibrary(library);

  const plex = getPlex();
  const fromPlex = {};
  let done = 0;
  const queue = showsToFetch.slice();
  async function worker() {
    while (queue.length) {
      const show = queue.shift();
      try {
        const episodes = await fetchPlexEpisodes(show.ratingKey);
        const key = libraryKey('tv', show.guids.tmdb);
        if (!watched[key]) watched[key] = {};
        episodes.forEach((episode) => {
          if (episode.viewCount > 0 && episode.season !== null && episode.episode !== null) {
            const epKey = episodeKey(episode.season, episode.episode);
            if (!watched[key][epKey]) {
              watched[key][epKey] = episode.lastViewedAt ? episode.lastViewedAt * 1000 : Date.now();
              if (!fromPlex[key]) fromPlex[key] = {};
              fromPlex[key][epKey] = watched[key][epKey];
            }
          }
        });
      } catch (err) {
        // Una serie que falle no debe tumbar toda la sincronización.
      }
      done += 1;
      if (onProgress && showsToFetch.length > 1) {
        onProgress('Importando vistos de Plex… ' + done + ' de ' + showsToFetch.length + ' series');
      }
    }
  }
  if (plex.server && showsToFetch.length) {
    await Promise.all([worker(), worker(), worker(), worker()]);
    // Solo se suma: mientras tanto pudo llegar progreso nuevo de la cuenta.
    const current = getWatched();
    Object.keys(fromPlex).forEach((key) => {
      current[key] = Object.assign({}, fromPlex[key], current[key]);
    });
    saveWatched(current);
  }
}

async function fetchPlexEpisodes(showRatingKey) {
  const plex = getPlex();
  if (!plex.server) return [];
  const payload = await plexFetch(
    plex.server.uri,
    '/library/metadata/' + encodeURIComponent(showRatingKey) + '/allLeaves',
    plex.server.accessToken,
    { timeoutMs: 20000 }
  );
  const episodes = plexMetadataArray(payload).filter((item) => !item.deletedAt).map((item) => ({
    ratingKey: String(item.ratingKey),
    title: item.title || '',
    season: item.parentIndex !== undefined ? Number(item.parentIndex) : null,
    episode: item.index !== undefined ? Number(item.index) : null,
    viewCount: item.viewCount || 0,
    viewOffset: item.viewOffset || 0,
    lastViewedAt: item.lastViewedAt || 0,
    duration: item.duration || 0
  }));
  rememberPlexEpisodes(showRatingKey, episodes);
  return episodes;
}

/* Qué capítulos hay en tu Plex. Se recuerda en este navegador para poder
   poner la etiqueta aunque el servidor no esté a mano. */
const PLEX_EPISODES_MS = 6 * 60 * 60 * 1000;

function rememberPlexEpisodes(showRatingKey, episodes) {
  const known = readJSON(LS.plexEpisodes, {});
  known[showRatingKey] = {
    at: Date.now(),
    keys: episodes.filter((item) => item.season !== null && item.episode !== null)
      .map((item) => episodeKey(item.season, item.episode)),
    seen: {} // cuándo se vio cada capítulo, en segundos
  };
  episodes.forEach((item) => {
    if (item.viewCount > 0 && item.lastViewedAt) known[showRatingKey].seen[episodeKey(item.season, item.episode)] = item.lastViewedAt;
  });
  writeJSON(LS.plexEpisodes, known);
}

// true / false si se sabe; null si aún no se ha podido mirar.
function plexHasEpisode(tmdbId, title, year, season, episode) {
  if (!readShared(LS.plex, {}).server) return null;
  const match = findPlexMatch('tv', tmdbId, title, year);
  if (!match) return false;
  const known = readShared(LS.plexEpisodes, {})[match.item.ratingKey];
  return known ? known.keys.includes(episodeKey(season, episode)) : null;
}

// «Visto el 3 dic 2026»: la fecha de Plex si la tiene; si no, la de cuando se marcó en la app.
function plexSeenDates(tmdbId, title, year) {
  const match = readShared(LS.plex, {}).server ? findPlexMatch('tv', tmdbId, title, year) : null;
  const known = match && !match.approximate ? readShared(LS.plexEpisodes, {})[match.item.ratingKey] : null;
  return (known && known.seen) || {};
}

function episodeSeenText(tmdbId, title, year, season, episode) {
  if (!isEpisodeWatched(tmdbId, season, episode)) return '';
  const key = episodeKey(season, episode);
  const fromPlex = plexSeenDates(tmdbId, title, year)[key];
  const time = fromPlex ? fromPlex * 1000 : Number((readShared(LS.watched, {})[libraryKey('tv', tmdbId)] || {})[key]);
  if (!(time > 1e11)) return 'Visto';
  return 'Visto el ' + new Date(time).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

/* Antes de fiarse de la etiqueta de una película se pregunta al servidor si
   el archivo existe de verdad (checkFiles). Se recuerda un día; si dijo que
   no, se vuelve a mirar a la hora. */
function plexFileExists(item) {
  if (!item || !plexItemIsReal(item, 'movie')) return false;
  const parts = [];
  (item.Media || []).forEach((media) => { parts.push.apply(parts, media.Part || []); });
  const no = (value) => value === false || value === 0 || value === '0';
  return parts.some((part) => !no(part.exists) && !no(part.accessible));
}

let plexCheckRunning = false;

async function verifyPlexMovies() {
  const plex = getPlex();
  if (!plex.server || plexCheckRunning) return;
  const checked = readJSON(LS.plexChecked, {});
  const index = plexCacheIndex();
  const keys = new Set();
  $$('[data-open-detail][data-type="movie"]').forEach((card) => {
    const title = $('.poster-title', card);
    const match = index.byTmdb['movie:' + card.dataset.id] ? { item: index.byTmdb['movie:' + card.dataset.id] }
      : title && $('.badge.plex', card) ? findPlexCandidate('movie', card.dataset.id, title.textContent, card.dataset.year || '') : null;
    if (match) keys.add(match.item.ratingKey);
  });
  if (state.detail && state.detail.data && state.detail.type === 'movie') {
    const match = findPlexCandidate('movie', state.detail.id, itemTitle(state.detail.data), itemYear(state.detail.data));
    if (match) keys.add(match.item.ratingKey);
  }
  const pending = Array.from(keys).filter((key) => {
    const saved = checked[key];
    return !saved || Date.now() - saved.at > (saved.ok ? 24 : 1) * 60 * 60 * 1000;
  }).slice(0, 60);
  if (!pending.length) return;
  plexCheckRunning = true;
  try {
    let items = [];
    try {
      const payload = await plexFetch(plex.server.uri, '/library/metadata/' + pending.map(encodeURIComponent).join(',') + '?checkFiles=1',
        plex.server.accessToken, { timeoutMs: 25000 });
      if (!payload.MediaContainer) return;
      items = plexMetadataArray(payload);
    } catch (err) {
      if (err.code !== 'PLEX_HTTP_404') return; // 404: no existe ninguna
    }
    const now = readJSON(LS.plexChecked, {});
    pending.forEach((key) => {
      now[key] = { at: Date.now(), ok: plexFileExists(items.find((item) => String(item.ratingKey) === key)) };
    });
    writeJSON(LS.plexChecked, now);
  } finally {
    plexCheckRunning = false;
  }
  dropWrongPlexBadges();
}

function dropWrongPlexBadges() {
  const has = (card) => {
    const title = $('.poster-title', card);
    return findPlexMatch('movie', card.dataset.id, title ? title.textContent : '', card.dataset.year || '');
  };
  $$('.poster-card[data-type="movie"]').forEach((card) => {
    const badge = $('.badge.plex', card);
    if (badge && !card.classList.contains('continue-card') && !has(card)) badge.remove();
  });
  $$('.hero[data-type="movie"]').forEach((hero) => {
    const chip = $('.plex-chip', hero);
    if (chip && !findPlexMatch('movie', hero.dataset.id, '', '')) chip.remove();
  });
  const detail = state.detail;
  if (state.view === 'detail' && detail && detail.data && detail.type === 'movie' && $('#plex-movie-file') &&
      !findPlexMatch('movie', detail.id, itemTitle(detail.data), itemYear(detail.data))) renderDetail();
}

function setPlexHidden(type, id, hidden) {
  const plex = getPlex();
  plex.hidden = Object.assign({}, plex.hidden);
  plex.hidden[type + ':' + id] = hidden;
  savePlex(plex);
}

function plexEpisodeBadgeHTML(tmdbId, title, year, season, episode) {
  return plexHasEpisode(tmdbId, title, year, season, episode)
    ? '<span class="badge plex" title="Este capítulo está en tu Plex">PLEX</span>' : '';
}

// Consulta los capítulos de las series que falten o lleven horas sin mirarse.
async function refreshPlexEpisodes(shows) {
  if (!getPlex().server) return false;
  const known = readJSON(LS.plexEpisodes, {});
  const pending = [];
  shows.forEach((show) => {
    const match = findPlexMatch('tv', show.id, show.title, show.year);
    if (!match || pending.includes(match.item.ratingKey)) return;
    const saved = known[match.item.ratingKey];
    const grew = saved && match.item.leafCount && match.item.leafCount !== saved.keys.length;
    const age = saved ? Date.now() - saved.at : Infinity;
    if (!(saved && saved.seen) || age > PLEX_EPISODES_MS || (grew && age > 10 * 60 * 1000)) pending.push(match.item.ratingKey);
  });
  if (!pending.length) return false;
  try { await ensurePlexReachable(); } catch (err) { return false; }
  async function worker() {
    while (pending.length) {
      try { await fetchPlexEpisodes(pending.shift()); } catch (err) { /* se queda con lo que se sabía */ }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return true;
}

const plexImageCache = {};
async function plexImageObjectUrl(path) {
  const plex = getPlex();
  if (!plex.server || !path) return '';
  if (plexImageCache[path]) return plexImageCache[path];
  try {
    const response = await fetchWithTimeout(
      plex.server.uri.replace(/\/+$/, '') + path,
      { headers: plexHeaders(plex.server.accessToken) },
      10000
    );
    if (!response.ok) return '';
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    plexImageCache[path] = url;
    return url;
  } catch (err) {
    return '';
  }
}

function disconnectPlex() {
  const plex = getPlex();
  const fresh = defaultPlexState();
  fresh.clientId = plex.clientId;
  fresh.importWatched = plex.importWatched;
  fresh.writeBack = plex.writeBack;
  savePlex(fresh);
  localStorage.removeItem(LS.plexEpisodes);
  localStorage.removeItem(LS.plexChecked);
  forgetShared(LS.plexEpisodes);
  forgetShared(LS.plexChecked);
  state.plexPendingServers = null;
  if (state.plexPinTimer) {
    clearInterval(state.plexPinTimer);
    state.plexPinTimer = null;
  }
}

/* ---------------- Render: tarjetas y vistas ---------------- */

function posterCardHTML(item, forcedType) {
  const type = forcedType || itemType(item);
  const title = itemTitle(item);
  const year = itemYear(item);
  const entry = getLibraryEntry(type, item.id);
  const poster = imgUrl(item.poster_path || item.poster, 'w342');
  return '<button class="poster-card" type="button" data-open-detail data-type="' + type + '" data-id="' + item.id + '" data-year="' + esc(year) + '">' +
    '<span class="poster-wrap">' +
      (poster
        ? '<img src="' + esc(poster) + '" alt="Póster de ' + esc(title) + '" loading="lazy">'
        : '<span class="poster-placeholder" aria-hidden="true">🎬</span>') +
      '<span class="badge">' + typeLabel(type) + '</span>' +
      plexBadgeHTML(type, item.id, title, year) +
      (entry && entry.favorite ? '<span class="badge fav" title="Favorita">★</span>' : '') +
    '</span>' +
    '<span class="poster-title">' + esc(title) + '</span>' +
    '<span class="poster-meta">' + esc([year, ratingText(item)].filter(Boolean).join(' · ')) + '</span>' +
  '</button>';
}

function rowHTML(title, items, forcedType) {
  const clean = (items || []).filter((item) => item && item.id);
  if (!clean.length) return '';
  return '<section class="row-section"><h2>' + esc(title) + '</h2><div class="poster-row">' +
    clean.slice(0, 20).map((item) => posterCardHTML(item, forcedType)).join('') +
    '</div></section>';
}

function continueWatchingHTML(type) {
  const plex = getPlex();
  const items = plex.continueWatching || [];
  if (!plex.server || !items.some((item) => item.type === type)) return '';
  const cards = items.map((item, index) => {
    if (item.type !== type) return '';
    const tmdbId = item.guids && item.guids.tmdb;
    const subtitle = item.episodeTitle
      ? ('T' + (item.season || '?') + ' E' + (item.episode || '?') + ' · ' + item.episodeTitle)
      : 'Película';
    const percent = item.duration > 0 ? Math.min(100, Math.round((item.viewOffset / item.duration) * 100)) : 0;
    const inner =
      '<span class="poster-wrap">' +
        '<span class="poster-placeholder" data-plex-thumb="' + index + '" aria-hidden="true">▶</span>' +
        '<span class="badge plex">PLEX</span>' +
      '</span>' +
      '<span class="poster-title">' + esc(item.title) + '</span>' +
      '<span class="poster-meta">' + esc(subtitle) + (percent ? ' · ' + percent + '%' : '') + '</span>' +
      (percent ? '<span class="progress" aria-hidden="true"><i style="width:' + percent + '%"></i></span>' : '');
    if (tmdbId && item.type === 'tv' && item.season && item.episode) {
      return '<button class="poster-card continue-card" type="button" data-open-episode data-id="' + esc(tmdbId) + '" data-season="' + esc(item.season) + '" data-episode="' + esc(item.episode) + '">' + inner + '</button>';
    }
    if (tmdbId) {
      return '<button class="poster-card continue-card" type="button" data-open-detail data-type="' + item.type + '" data-id="' + esc(tmdbId) + '">' + inner + '</button>';
    }
    return '<div class="poster-card continue-card">' + inner + '</div>';
  }).join('');
  return '<section class="row-section"><h2>Seguir viendo</h2><div class="poster-row">' + cards + '</div></section>';
}

async function hydrateContinueWatching() {
  const plex = getPlex();
  const placeholders = $$('[data-plex-thumb]');
  for (let i = 0; i < placeholders.length; i++) {
    const item = (plex.continueWatching || [])[Number(placeholders[i].dataset.plexThumb)];
    if (!item || !item.thumb) continue;
    const url = await plexImageObjectUrl(item.thumb);
    if (url && placeholders[i].isConnected) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      img.loading = 'lazy';
      placeholders[i].replaceWith(img);
    }
  }
}

/* Sinopsis recogida: se ven unas líneas y una flechita la despliega
   o la contrae. La flechita va en la propia tarjeta. */
function synopsisHTML(text, extraClass) {
  if (!text) return '';
  return '<div class="synopsis ' + (extraClass || '') + '">' +
    '<p class="synopsis-text">' + esc(text) + '</p>' +
    '<button class="synopsis-toggle" type="button" data-synopsis-toggle aria-expanded="false" ' +
      'aria-label="Desplegar la sinopsis" title="Desplegar la sinopsis">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.500l6 6 6-6"/></svg></button></div>';
}

/* ---------------- Ficha de serie / película ---------------- */

async function openDetail(type, id, wantedSeason) {
  rememberPlace();
  rememberTab();
  $('#view').style.paddingBottom = '';
  if (state.view === 'person') pushTrail();
  if (SWIPE_TABS.includes(state.view)) state.lastTab = state.view;
  state.view = 'detail';
  state.episode = null;
  updateNav();
  const view = $('#view');
  view.innerHTML = loadingHTML('Cargando ficha…');
  setScrollY(0);
  try {
    const basePath = '/' + type + '/' + id;
    const requests = [
      tmdbFetch(basePath, { append_to_response: 'credits,recommendations,similar,external_ids' }),
      tmdbFetch(basePath + '/watch/providers').catch(() => null),
      tmdbFetch(basePath + '/videos').catch(() => null),
      tmdbFetch(basePath + '/videos', { language: 'en-US' }).catch(() => null)
    ];
    const results = await Promise.all(requests);
    const data = results[0];
    data._providers = results[1];
    data._videos = mergeVideos(results[2], results[3]);
    state.detail = {
      type: type,
      id: Number(id),
      data: data,
      season: null,
      episodes: [],
      plexEpisodes: null
    };
    renderDetail();
    if (type === 'tv') {
      const seasons = (data.seasons || []).filter((season) => season.season_number > 0);
      const firstSeason = seasons.length ? seasons[0].season_number : 1;
      const wanted = seasons.some((season) => season.season_number === Number(wantedSeason));
      loadSeason(wanted ? Number(wantedSeason) : firstSeason);
    }
    loadPlexDetailData();
  } catch (err) {
    view.innerHTML = '<button class="btn secondary small-btn" type="button" data-nav-go="back">← Volver</button>' +
      errorHTML(err.message, 'retry-detail');
    state.detail = { type: type, id: Number(id), data: null };
  }
}

function mergeVideos(primary, fallback) {
  const seen = {};
  const videos = [];
  [primary, fallback].forEach((payload) => {
    ((payload && payload.results) || []).forEach((video) => {
      if (video.site === 'YouTube' && video.key && !seen[video.key]) {
        seen[video.key] = true;
        videos.push(video);
      }
    });
  });
  videos.sort((a, b) => {
    const score = (video) => (video.type === 'Trailer' ? 0 : video.type === 'Teaser' ? 1 : 2);
    return score(a) - score(b);
  });
  return videos;
}

// Tu Plex y las plataformas, en una sola tarjeta.
function whereHTML(type, data) {
  return '<section class="card where-card"><h2>Dónde verla</h2>' + plexPanelHTML(type, data) + providersHTML(data) + '</section>';
}

function providersHTML(data) {
  const spain = (data._providers && data._providers.results && data._providers.results.ES) || {};
  const html = [
    ['flatrate', 'En suscripción'],
    ['free', 'Gratis con anuncios'],
    ['ads', 'Con anuncios'],
    ['rent', 'Alquiler'],
    ['buy', 'Compra']
  ].map((group) => {
    const providers = spain[group[0]] || [];
    if (!providers.length) return '';
    return '<h3>' + group[1] + '</h3><div class="providers">' + providers.map((provider) =>
      // Solo el icono; el nombre queda para lectores de pantalla o si no hay icono.
      provider.logo_path
        ? '<img class="provider" src="' + esc(imgUrl(provider.logo_path, 'w92')) + '" alt="' + esc(provider.provider_name) + '" title="' + esc(provider.provider_name) + '" loading="lazy">'
        : '<span class="provider">' + esc(provider.provider_name) + '</span>'
    ).join('') + '</div>';
  }).join('');
  // JustWatch pide que se la cite donde se usan sus datos.
  return html ? html + '<p class="where-source">Plataformas en España: JustWatch</p>'
    : '<p class="muted">Ahora mismo no está en ninguna plataforma de España.</p>';
}

// Carátulas de los actores: nombre del personaje y, debajo, el del actor.
function castHTML(people) {
  const cast = (people || []).filter((person, index, all) => all.findIndex((other) => other.id === person.id) === index).slice(0, 30);
  if (!cast.length) return '';
  return '<section class="row-section"><h2>Reparto</h2><div class="cast-row">' + cast.map((person) =>
    '<button class="cast-card" type="button" data-open-person="' + esc(person.id) + '">' +
      (person.profile_path
        ? '<img src="' + esc(imgUrl(person.profile_path, 'w185')) + '" alt="" loading="lazy">'
        : '<span class="poster-placeholder" aria-hidden="true">👤</span>') +
      (person.character ? '<strong>' + esc(person.character) + '</strong><span>' + esc(person.name) + '</span>' : '<strong>' + esc(person.name) + '</strong>') +
    '</button>').join('') + '</div></section>';
}

const ACTION_ICONS = {
  want: '<path d="M6 3.500h12v17l-6-4.500-6 4.500z"/>',
  watching: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/>',
  watched: '<path d="M4.500 12.500l5 5 10-11"/>',
  favorite: '<path d="M12 3.500l2.600 5.400 5.900.800-4.300 4.100 1.100 5.900-5.300-2.900-5.300 2.900 1.100-5.900-4.300-4.100 5.900-.800z"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  remove: '<path d="M4 6.500h16M9 6.500V4h6v2.500M6.500 6.500l.800 13.500h9.400l.800-13.500M10 10.500v6M14 10.500v6"/>',
  trailer: '<rect x="2.500" y="5" width="19" height="14" rx="4"/><path d="M10 9l5.200 3-5.200 3z"/>'
};

function actionIconHTML(name) {
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + ACTION_ICONS[name] + '</svg>';
}

// Solo iconos: el nombre queda para lectores de pantalla y al pasar el ratón.
function libraryControlsHTML(type, data, trailer) {
  const entry = getLibraryEntry(type, data.id);
  const button = (attributes, icon, label, active) =>
    '<button type="button" ' + attributes + ' class="' + (active ? 'active' : '') + '" aria-label="' + label + '" title="' + label + '"' +
      (active === undefined ? '' : ' aria-pressed="' + Boolean(active) + '"') + '>' + actionIconHTML(icon) + '</button>';
  return '<div class="status-actions" role="group" aria-label="Estado en tu lista">' +
    ['want', 'watching', 'watched'].map((value) =>
      button('data-set-status="' + value + '"', value, STATUS_LABELS[value], Boolean(entry && entry.status === value))).join('') +
    button('data-toggle-favorite', 'favorite', 'Favorita', Boolean(entry && entry.favorite)) +
    (trailer
      ? '<a class="trailer" href="https://www.youtube.com/watch?v=' + esc(trailer.key) + '" target="_blank" rel="noopener" ' +
        'aria-label="Ver tráiler en YouTube" title="Ver tráiler en YouTube">' + actionIconHTML('trailer') + '</a>' : '') +
    (entry ? button('data-remove-library', 'remove', 'Quitar de mi lista') : '') +
  '</div>';
}

// De Plex, solo el icono: si está, se ve la baldosa PLEX (y abre Plex);
// si no está, no aparece nada. Sin textos de servidor, archivo ni biblioteca.
function plexPanelHTML(type, data) {
  const plex = getPlex();
  if (!plex.server) return '';
  const match = findPlexMatch(type, data.id, itemTitle(data), itemYear(data));
  if (!match) return '';
  const openUrl = plex.server.machineId
    ? 'https://app.plex.tv/desktop/#!/server/' + encodeURIComponent(plex.server.machineId) +
      '/details?key=' + encodeURIComponent('/library/metadata/' + match.item.ratingKey)
    : '';
  const tile = openUrl
    ? '<a class="plex-tile" href="' + esc(openUrl) + '" target="_blank" rel="noopener" aria-label="Está en tu Plex: abrir en Plex" title="Está en tu Plex">PLEX</a>'
    : '<span class="plex-tile" title="Está en tu Plex">PLEX</span>';
  return '<div class="plex-icon-row">' + tile + '</div>';
}

// Antes enseñaba el archivo de Plex; ahora de Plex solo va el icono.
async function loadPlexMovieFile() {}

async function loadPlexDetailData() {
  const detail = state.detail;
  if (detail && detail.data && detail.type === 'movie') {
    await verifyPlexMovies();
    loadPlexMovieFile();
    return;
  }
  if (!detail || !detail.data || detail.type !== 'tv') return;
  const plex = getPlex();
  if (!plex.server) return;
  const match = findPlexMatch('tv', detail.id, itemTitle(detail.data), itemYear(detail.data));
  if (!match) return;
  try {
    const episodes = await fetchPlexEpisodes(match.item.ratingKey);
    if (!state.detail || state.detail.id !== detail.id) return;
    state.detail.plexEpisodes = episodes;
    renderSeasonEpisodes();
    const next = episodes
      .filter((episode) => episode.viewCount === 0 && episode.season !== null)
      .sort((a, b) => (a.season - b.season) || (a.episode - b.episode))[0];
    const box = $('#plex-next-episode');
    if (box) {
      box.textContent = next
        ? 'Siguiente: T' + next.season + ' E' + next.episode + (next.title ? ' · ' + next.title : '')
        : 'No quedan episodios sin ver en tu Plex.';
      box.classList.remove('muted');
    }
    if (getPlex().importWatched && !match.approximate) {
      const watched = getWatched();
      const key = libraryKey('tv', detail.id);
      if (!watched[key]) watched[key] = {};
      let changed = false;
      episodes.forEach((episode) => {
        if (episode.viewCount > 0 && episode.season !== null && episode.episode !== null) {
          const epKey = episodeKey(episode.season, episode.episode);
          if (!watched[key][epKey]) {
            watched[key][epKey] = episode.lastViewedAt ? episode.lastViewedAt * 1000 : Date.now();
            changed = true;
          }
        }
      });
      if (changed) {
        saveWatched(watched);
        renderSeasonEpisodes();
        updateDetailProgress();
      }
    }
  } catch (err) {
    const box = $('#plex-next-episode');
    if (box) box.textContent = 'No se pudieron leer los episodios de Plex: ' + err.message;
  }
}

function detailMetaHTML(type, data) {
  const parts = [];
  parts.push(typeLabel(type));
  const year = itemYear(data);
  if (year) parts.push(year);
  parts.push(ratingText(data) + (data.vote_count ? ' (' + data.vote_count + ' votos)' : ''));
  if (type === 'movie' && data.runtime) parts.push(data.runtime + ' min');
  if (type === 'tv') {
    if (data.number_of_seasons) parts.push(data.number_of_seasons + ' temporada' + (data.number_of_seasons === 1 ? '' : 's'));
    if (data.number_of_episodes) parts.push(data.number_of_episodes + ' episodios');
    const runtime = (data.episode_run_time || [])[0];
    if (runtime) parts.push('~' + runtime + ' min/ep.');
  }
  let html = '<p class="meta-line">' + esc(parts.join(' · ')) + '</p>';
  if (type === 'tv') {
    const networks = (data.networks || []).map((network) => network.name).filter(Boolean);
    if (data.status) html += '<p class="meta-line">Estado: ' + esc(translateTvStatus(data.status)) + (networks.length ? ' · ' + esc(networks.join(', ')) : '') + '</p>';
    if (data.first_air_date) html += '<p class="meta-line">Primera emisión: ' + esc(formatDate(data.first_air_date)) + '</p>';
    if (data.next_episode_to_air) {
      const next = data.next_episode_to_air;
      html += '<p class="meta-line">Próximo episodio: T' + next.season_number + ' E' + next.episode_number +
        (next.air_date ? ' · ' + esc(formatDate(next.air_date)) : '') +
        (next.name ? ' · ' + esc(next.name) : '') + '</p>';
    }
    if (data.last_episode_to_air) {
      const last = data.last_episode_to_air;
      html += '<p class="meta-line">Último episodio: T' + last.season_number + ' E' + last.episode_number +
        (last.air_date ? ' · ' + esc(formatDate(last.air_date)) : '') +
        (last.name ? ' · ' + esc(last.name) : '') + '</p>';
    }
  } else {
    if (data.release_date) html += '<p class="meta-line">Estreno: ' + esc(formatDate(data.release_date)) + '</p>';
    if (data.status) html += '<p class="meta-line">Estado: ' + esc(data.status) + '</p>';
  }
  const genres = (data.genres || []).map((genre) => genre.name).filter(Boolean);
  if (genres.length) {
    html += '<div class="chips">' + genres.map((genre) => '<span class="chip">' + esc(genre) + '</span>').join('') + '</div>';
  }
  return html;
}

function translateTvStatus(status) {
  const map = {
    'Returning Series': 'En emisión',
    'Ended': 'Finalizada',
    'Canceled': 'Cancelada',
    'In Production': 'En producción',
    'Planned': 'Planeada',
    'Pilot': 'Piloto'
  };
  return map[status] || status;
}

function updateDetailProgress() {
  const detail = state.detail;
  const box = $('#detail-progress');
  if (!detail || !detail.data || detail.type !== 'tv' || !box) return;
  // Los especiales (temporada 0) no cuentan para el total de la serie.
  const keys = Object.keys(readShared(LS.watched, {})[libraryKey('tv', detail.id)] || {});
  const seasons = (detail.data.seasons || []).filter((season) => season.season_number > 0);
  const line = (name, watched, total) => {
    const percent = total > 0 ? Math.min(100, Math.round((watched / total) * 100)) : 0;
    return '<p class="progress-label"><span>' + name + '</span><strong>' + watched + ' de ' + total + '</strong> (' + percent + '%)</p>' +
      '<div class="progress"><i style="width:' + percent + '%"></i></div>';
  };
  const count = (season) => keys.filter((key) => key.startsWith(season + ':')).length;
  let html = line(seasons.length > 1 ? 'Serie completa' : 'Episodios vistos', keys.filter((key) => !key.startsWith('0:')).length, detail.data.number_of_episodes || 0);
  const current = (detail.data.seasons || []).find((season) => season.season_number === detail.season);
  if (seasons.length > 1 && current) {
    html += line(detail.season ? 'Temporada ' + detail.season : 'Especiales', count(detail.season), current.episode_count || detail.episodes.length);
  }
  box.innerHTML = html;
}

function renderDetail() {
  const detail = state.detail;
  if (!detail || !detail.data) return;
  loadRatings({ type: detail.type, data: detail.data, vote: detail.data.vote_average });
  const type = detail.type;
  const data = detail.data;
  const title = itemTitle(data);
  const trailer = (data._videos || [])[0];
  const recommendations = []
    .concat((data.recommendations && data.recommendations.results) || [])
    .concat((data.similar && data.similar.results) || [])
    .filter((item, index, list) => item.id !== data.id && list.findIndex((other) => other.id === item.id) === index);

  let html = '<button class="btn secondary small-btn" type="button" data-nav-go="back">← Volver</button>';
  if (data.backdrop_path) {
    html += '<div class="detail-backdrop" style="margin-top:14px"><img src="' + esc(imgUrl(data.backdrop_path, 'w1280')) + '" alt=""></div>';
  }
  html += '<div class="detail-head">' +
    '<span class="poster-wrap">' +
      (data.poster_path
        ? '<img src="' + esc(imgUrl(data.poster_path, 'w342')) + '" alt="Póster de ' + esc(title) + '">'
        : '<span class="poster-placeholder" aria-hidden="true">🎬</span>') +
      plexBadgeHTML(type, data.id, title, itemYear(data)) +
    '</span>' +
    '<div><h1>' + esc(title) + '</h1>' + detailMetaHTML(type, data) + '</div>' +
  '</div>' + ratingsRowHTML({ type: type, data: data, vote: data.vote_average });

  html += libraryControlsHTML(type, data, trailer);
  if (data.overview) {
    html += '<section class="card"><h2>Sinopsis</h2>' + synopsisHTML(data.overview) + '</section>';
  }
  html += whereHTML(type, data);

  if (type === 'tv') {
    const seasons = (data.seasons || []).slice().sort((a, b) => a.season_number - b.season_number);
    html += '<section class="card"><h2>Temporadas y episodios</h2>' +
      '<div id="detail-progress"></div>' +
      '<label class="field"><span>Temporada</span><select id="season-select">' +
      seasons.map((season) =>
        '<option value="' + season.season_number + '">' +
        esc(season.season_number === 0 ? 'Especiales' : 'Temporada ' + season.season_number) +
        (season.episode_count ? ' (' + season.episode_count + ' episodios)' : '') +
        '</option>'
      ).join('') +
      '</select></label>' +
      '<div class="actions">' +
        '<button class="btn secondary small-btn" type="button" data-mark-season="watched">Marcar temporada vista</button>' +
        '<button class="btn secondary small-btn" type="button" data-mark-season="unwatched">Desmarcar temporada</button>' +
      '</div>' +
      '<div id="season-episodes">' + loadingHTML('Cargando episodios…') + '</div>' +
    '</section>';
  }

  html += castHTML(data.credits && data.credits.cast);
  html += rowHTML('Recomendadas y parecidas', recommendations, type);
  html += '<p class="footer-note">Datos e imágenes de TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>';

  $('#view').innerHTML = html;
  updateDetailProgress();
  bindDetailActions();

  const seasonSelect = $('#season-select');
  if (seasonSelect && detail.season !== null) seasonSelect.value = String(detail.season);
  if (seasonSelect) {
    seasonSelect.addEventListener('change', () => loadSeason(Number(seasonSelect.value)));
  }
  if (type === 'tv' && detail.episodes.length) renderSeasonEpisodes();
}

function bindDetailActions() {
  const detail = state.detail;
  if (!detail || !detail.data) return;
  const type = detail.type;
  const data = detail.data;

  $$('[data-set-status]').forEach((button) => {
    button.addEventListener('click', async () => {
      upsertLibraryEntry(type, data, { status: button.dataset.setStatus });
      toast(STATUS_LABELS[button.dataset.setStatus] + ': ' + itemTitle(data));
      if (type === 'movie' && button.dataset.setStatus === 'watched') {
        await writeBackMovie(true);
      }
      renderDetail();
      if (detail.season !== null && type === 'tv') renderSeasonEpisodes();
      loadPlexDetailData();
    });
  });

  const favoriteButton = $('[data-toggle-favorite]');
  if (favoriteButton) {
    favoriteButton.addEventListener('click', () => {
      const entry = getLibraryEntry(type, data.id);
      upsertLibraryEntry(type, data, { favorite: !(entry && entry.favorite) });
      toast(entry && entry.favorite ? 'Quitada de favoritas' : 'Añadida a favoritas');
      renderDetail();
      if (detail.season !== null && type === 'tv') renderSeasonEpisodes();
      loadPlexDetailData();
    });
  }

  const removeButton = $('[data-remove-library]');
  if (removeButton) {
    removeButton.addEventListener('click', () => {
      removeLibraryEntry(type, data.id);
      toast('Quitada de tu lista. El progreso de episodios se conserva.');
      renderDetail();
      if (detail.season !== null && type === 'tv') renderSeasonEpisodes();
      loadPlexDetailData();
    });
  }

  $$('[data-mark-season]').forEach((button) => {
    button.addEventListener('click', async () => {
      const watchedFlag = button.dataset.markSeason === 'watched';
      const episodes = detail.episodes || [];
      episodes.forEach((episode) => {
        setEpisodeWatched(detail.id, episode.season_number, episode.episode_number, watchedFlag);
      });
      if (watchedFlag) {
        const entry = getLibraryEntry('tv', detail.id);
        if (!entry || entry.status === 'want') upsertLibraryEntry('tv', data, { status: 'watching' });
      }
      renderSeasonEpisodes();
      updateDetailProgress();
      await writeBackSeason(watchedFlag);
    });
  });
}

async function writeBackMovie(watchedFlag) {
  const detail = state.detail;
  if (!detail || detail.type !== 'movie') return;
  const match = findPlexMatch('movie', detail.id, itemTitle(detail.data), itemYear(detail.data));
  if (match) await maybeWriteBackToPlex(match, match.item.ratingKey, watchedFlag);
}

async function writeBackSeason(watchedFlag) {
  const detail = state.detail;
  const plex = getPlex();
  if (!detail || !plex.writeBack || !plex.server) return;
  const match = findPlexMatch('tv', detail.id, itemTitle(detail.data), itemYear(detail.data));
  if (!match || match.approximate) return;
  if (!detail.plexEpisodes) {
    try {
      detail.plexEpisodes = await fetchPlexEpisodes(match.item.ratingKey);
    } catch (err) {
      toast('Se guardó en Visto y No Visto, pero no se pudo leer Plex para marcar la temporada.');
      return;
    }
  }
  const seasonEpisodes = (detail.episodes || []).map((episode) => episode.episode_number);
  const targets = detail.plexEpisodes.filter((episode) =>
    episode.season === detail.season && seasonEpisodes.includes(episode.episode));
  for (let i = 0; i < targets.length; i++) {
    await maybeWriteBackToPlex(match, targets[i].ratingKey, watchedFlag);
  }
}

async function loadSeason(seasonNumber) {
  const detail = state.detail;
  if (!detail || detail.type !== 'tv') return;
  detail.season = seasonNumber;
  updateDetailProgress();
  const box = $('#season-episodes');
  const select = $('#season-select');
  if (select) select.value = String(seasonNumber);
  if (box) box.innerHTML = loadingHTML('Cargando episodios de la temporada ' + seasonNumber + '…');
  try {
    const data = await tmdbFetch('/tv/' + detail.id + '/season/' + seasonNumber);
    if (!state.detail || state.detail.id !== detail.id || state.detail.season !== seasonNumber) return;
    detail.episodes = data.episodes || [];
    renderSeasonEpisodes();
  } catch (err) {
    if (box && box.isConnected) box.innerHTML = errorHTML(err.message, 'retry-season');
  }
}

function renderSeasonEpisodes() {
  const detail = state.detail;
  const box = $('#season-episodes');
  if (!detail || !box) return;
  const episodes = detail.episodes || [];
  if (!episodes.length) {
    box.innerHTML = '<div class="empty">TMDB no tiene episodios para esta temporada todavía.</div>';
    return;
  }
  box.innerHTML = episodes.map((episode) => {
    const watched = isEpisodeWatched(detail.id, episode.season_number, episode.episode_number);
    return '<article class="episode ' + (watched ? 'watched' : '') + '" data-open-episode data-id="' + detail.id + '" data-season="' + episode.season_number + '" data-episode="' + episode.episode_number + '">' +
      '<span class="still">' +
        (episode.still_path
          ? '<img src="' + esc(imgUrl(episode.still_path, 'w300')) + '" alt="" loading="lazy">'
          : '<span class="poster-placeholder" aria-hidden="true">▶</span>') +
        plexEpisodeBadgeHTML(detail.id, itemTitle(detail.data), itemYear(detail.data), episode.season_number, episode.episode_number) +
      '</span>' +
      '<div class="episode-body">' +
        '<h4><button type="button">' + episode.episode_number + '. ' + esc(episode.name || 'Episodio ' + episode.episode_number) + '</button></h4>' +
        '<span class="poster-meta">' + esc([
          episode.air_date ? formatDate(episode.air_date) : '',
          episode.runtime ? episode.runtime + ' min' : '',
          episode.vote_average ? '★ ' + Number(episode.vote_average).toFixed(1) : ''
        ].filter(Boolean).join(' · ')) + '</span>' +
        (watched ? '<span class="seen-date">✓ ' + esc(episodeSeenText(detail.id, itemTitle(detail.data), itemYear(detail.data), episode.season_number, episode.episode_number)) + '</span>' : '') +
        synopsisHTML(episode.overview, 'synopsis-episode') +
      '</div>' +
      '<button class="check-button ' + (watched ? 'on' : '') + '" type="button" ' +
        'data-toggle-episode="' + episode.episode_number + '" ' +
        'aria-label="' + (watched ? 'Desmarcar' : 'Marcar') + ' episodio ' + episode.episode_number + ' como visto" ' +
        'aria-pressed="' + watched + '">✓</button>' +
    '</article>';
  }).join('');

  $$('[data-toggle-episode]', box).forEach((button) => {
    button.addEventListener('click', async () => {
      const episodeNumber = Number(button.dataset.toggleEpisode);
      const nowWatched = !isEpisodeWatched(detail.id, detail.season, episodeNumber);
      setEpisodeWatched(detail.id, detail.season, episodeNumber, nowWatched);
      if (nowWatched) {
        const entry = getLibraryEntry('tv', detail.id);
        if (!entry || entry.status === 'want') {
          upsertLibraryEntry('tv', detail.data, { status: 'watching' });
        }
      }
      renderSeasonEpisodes();
      updateDetailProgress();
      const match = findPlexMatch('tv', detail.id, itemTitle(detail.data), itemYear(detail.data));
      if (match && !match.approximate && getPlex().writeBack) {
        if (!detail.plexEpisodes) {
          try {
            detail.plexEpisodes = await fetchPlexEpisodes(match.item.ratingKey);
          } catch (err) {
            toast('Se guardó en Visto y No Visto, pero no se pudo leer Plex.');
            return;
          }
        }
        const plexEpisode = detail.plexEpisodes.find((episode) =>
          episode.season === detail.season && episode.episode === episodeNumber);
        if (plexEpisode) await maybeWriteBackToPlex(match, plexEpisode.ratingKey, nowWatched);
      }
    });
  });
}

/* ---------------- Ajustes ---------------- */

function renderSettings(view) {
  const plex = getPlex();
  view.innerHTML =
    '<h1 class="visually-hidden">Ajustes</h1>' +

    accountSettingsHTML() +

    '<section class="card"><h2>TMDB</h2>' +
      '<p class="muted">Catálogo de series y películas en español, con dónde verlas en España. ' +
      'Funciona directamente, sin que tengas que pegar ningún token: el acceso a TMDB lo pone el servidor de la app.</p>' +
    '</section>' +

    '<section class="card plex-panel"><h2>Plex</h2><div id="plex-settings">' +
      plexSettingsHTML(plex) +
    '</div></section>' +

    '<section class="card"><h2>Tus datos</h2>' +
      '<p class="muted">Tus series, películas, favoritas y episodios vistos se guardan <strong>en tu cuenta</strong> y aparecen en todos los dispositivos donde entres. La conexión con Plex también, cifrada, salvo que lo desactives en el apartado de Plex.</p>' +
      '<div class="actions">' +
        '<button class="btn secondary" type="button" id="export-data">Exportar copia JSON</button>' +
        '<label class="btn secondary" for="import-data-file" style="cursor:pointer">Importar copia JSON</label>' +
        '<input id="import-data-file" type="file" accept="application/json,.json" hidden>' +
      '</div>' +
      '<div id="data-message"></div>' +
      '<p class="small muted">La copia incluye tu lista y progreso. No incluye el token de Plex.</p>' +
    '</section>' +

    '<section class="card"><h2>Aplicación</h2>' +
      '<p>Versión instalada: <strong>' + APP_VERSION + '</strong></p>' +
      '<div class="actions"><button class="btn secondary" type="button" id="check-update">Buscar actualización</button></div>' +
      '<div id="update-message"></div>' +
      '<p class="small muted">Actualizar no borra tu lista ni tu progreso.</p>' +
    '</section>' +

    '<section class="card"><h2>Privacidad</h2>' +
      '<p><a href="privacidad.html">Política de privacidad</a> · <a href="privacidad.html#eliminar">Eliminar tu cuenta</a></p>' +
    '</section>' +

    '<section class="card"><h2>Créditos y atribuciones</h2>' +
      '<p>Datos e imágenes de series y películas: <a href="https://www.themoviedb.org" target="_blank" rel="noopener">TMDB</a>. ' +
      'This product uses the TMDB API but is not endorsed or certified by TMDB.</p>' +
      '<p>Disponibilidad en plataformas de streaming en España: <strong>JustWatch</strong>, a través de TMDB.</p>' +
      '<p>La conexión con Plex usa la API de tu propio Plex Media Server. Plex es una marca de Plex, Inc.; esta app no está afiliada a Plex.</p>' +
    '</section>';

  bindAccountSettings();
  bindPlexSettings();
  bindDataSettings();
  const updateButton = $('#check-update');
  if (updateButton) {
    updateButton.addEventListener('click', () => checkForUpdates(true));
  }
}

function plexSettingsHTML(plex) {
  if (!plex.server) {
    return '<p class="muted">Conecta tu Plex Media Server para ver qué series y películas ya tienes, importar lo visto y seguir tu progreso. Consultar tu biblioteca no necesita Plex Pass.</p>' +
      '<div class="actions"><button class="btn" type="button" id="plex-connect-pin">Conectar con Plex</button></div>' +
      '<div id="plex-pin-box"></div>' +
      '<details><summary>Conexión manual avanzada (URL y token)</summary>' +
        '<form id="plex-manual-form">' +
          '<label class="field"><span>URL de tu servidor Plex</span>' +
          '<input id="plex-manual-url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="http://192.168.1.130:32400"></label>' +
          '<label class="field"><span>X-Plex-Token</span>' +
          '<input id="plex-manual-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Pega tu token de Plex"></label>' +
          '<button class="btn secondary" type="submit">Conectar manualmente</button>' +
          '<p class="small muted">El token de Plex equivale a una contraseña de tu cuenta: no lo compartas. Se guarda en este navegador y, cifrado, en tu cuenta. Si la app está en HTTPS y tu servidor responde por HTTP en una IP local, el navegador puede bloquear la llamada; en ese caso usa «Conectar con Plex» (conexión plex.direct) o entra estando en casa o por tu VPN. No abras el puerto 32400 a internet.</p>' +
        '</form>' +
      '</details>' +
      '<div id="plex-message"></div>' +
      plexTogglesHTML(plex);
  }

  const sections = (plex.sections || []).map((section) =>
    '<label class="check-row"><input type="checkbox" data-plex-section="' + esc(section.key) + '" ' +
    (section.selected ? 'checked' : '') + '><span>' + esc(section.title) +
    ' <span class="muted">(' + (section.type === 'show' ? 'series' : 'películas') + ')</span></span></label>'
  ).join('');

  return '<div class="ok-box">Conectado a <strong>' + esc(plex.server.name || 'Plex') + '</strong>' +
    '<br><span class="small">' + esc(plex.server.uri) + '</span>' +
    '<br><span class="small">Última sincronización: ' + esc(formatDateTime(plex.lastSync)) +
    ' · ' + (plex.cache || []).length + ' títulos en caché local</span></div>' +
    (plex.lastError ? '<div class="error-box">La última sincronización falló. ' + esc(plex.lastError) + '</div>' : '') +
    '<h3>Bibliotecas a sincronizar</h3>' +
    (sections || '<p class="muted">No se encontraron bibliotecas de series o películas en este servidor.</p>') +
    '<div class="actions">' +
      '<button class="btn" type="button" id="plex-sync">Sincronizar ahora</button>' +
      '<button class="btn danger" type="button" id="plex-disconnect">Desconectar Plex</button>' +
    '</div>' +
    '<div id="plex-message"></div>' +
    plexTogglesHTML(plex) +
    '<p class="small muted">Sincroniza solo con Plex cada hora mientras la app esté abierta, también fuera de casa si tu servidor tiene el acceso remoto o el relay activado.</p>' +
    '<p class="small muted">Desconectar borra los tokens y la caché de Plex de este navegador. Tu lista y tu progreso de Visto y No Visto se quedan.</p>';
}

function plexTogglesHTML(plex) {
  return '<div class="switch-row"><div><strong>Importar vistos desde Plex</strong>' +
      '<p>Al sincronizar, suma a tu progreso los episodios y películas vistos en Plex. No borra vistos que tengas solo en Visto y No Visto.</p></div>' +
      '<label class="switch"><input type="checkbox" id="plex-import-watched" ' + (plex.importWatched ? 'checked' : '') + '><i></i></label></div>' +
    '<div class="switch-row"><div><strong>Marcar también en Plex</strong>' +
      '<p>Cuando marques un episodio o película como vista en Visto y No Visto, márcalo también en tu Plex. Solo con coincidencia segura por identificador TMDB.</p></div>' +
      '<label class="switch"><input type="checkbox" id="plex-write-back" ' + (plex.writeBack ? 'checked' : '') + '><i></i></label></div>' +
    plexRememberHTML(plex);
}

function plexMessage(html) {
  const box = $('#plex-message');
  if (box) box.innerHTML = html;
}

function refreshPlexSettings() {
  const box = $('#plex-settings');
  if (box) {
    box.innerHTML = plexSettingsHTML(getPlex());
    bindPlexSettings();
  }
  state.homeCache = null;
}

function bindPlexSettings() {
  const importToggle = $('#plex-import-watched');
  if (importToggle) {
    importToggle.addEventListener('change', () => {
      const plex = getPlex();
      plex.importWatched = importToggle.checked;
      savePlex(plex);
      toast(importToggle.checked ? 'Se importarán los vistos de Plex al sincronizar.' : 'Ya no se importarán vistos desde Plex.');
    });
  }
  const writeToggle = $('#plex-write-back');
  if (writeToggle) {
    writeToggle.addEventListener('change', () => {
      const plex = getPlex();
      plex.writeBack = writeToggle.checked;
      savePlex(plex);
      toast(writeToggle.checked ? 'Lo que marques aquí se marcará también en Plex.' : 'Ya no se escribirá en Plex.');
    });
  }

  bindPlexRemember();

  const pinButton = $('#plex-connect-pin');
  if (pinButton) pinButton.addEventListener('click', startPlexPinFlow);

  const manualForm = $('#plex-manual-form');
  if (manualForm) {
    manualForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const uri = $('#plex-manual-url').value.trim().replace(/\/+$/, '');
      const token = $('#plex-manual-token').value.trim();
      if (!uri || !token) {
        plexMessage(errorHTML('Escribe la URL de tu servidor Plex y pega tu X-Plex-Token.'));
        return;
      }
      let parsed;
      try {
        parsed = new URL(uri);
      } catch (err) {
        plexMessage(errorHTML('La URL no es válida. Ejemplo: http://192.168.1.130:32400'));
        return;
      }
      const hint = plexConnectionHint(uri);
      plexMessage(loadingHTML('Probando conexión con ' + parsed.host + '…'));
      try {
        await connectPlexServer({
          name: 'Plex',
          machineId: '',
          accessToken: token,
          connections: [{ uri: uri, protocol: parsed.protocol.replace(':', ''), local: isPrivateHost(parsed.hostname), relay: false }]
        });
        toast('Plex conectado. Sincronizando biblioteca…');
        refreshPlexSettings();
        await runPlexSync();
      } catch (err) {
        plexMessage(errorHTML(hint && err.code === 'PLEX_UNREACHABLE' ? hint : err.message));
      }
    });
  }

  $$('[data-plex-section]').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      const plex = getPlex();
      plex.sections = plex.sections.map((section) =>
        section.key === checkbox.dataset.plexSection
          ? Object.assign({}, section, { selected: checkbox.checked })
          : section);
      savePlex(plex);
    });
  });

  const syncButton = $('#plex-sync');
  if (syncButton) syncButton.addEventListener('click', runPlexSync);

  const disconnectButton = $('#plex-disconnect');
  if (disconnectButton) {
    disconnectButton.addEventListener('click', () => {
      disconnectPlex();
      forgetPlexLink().catch(() => {});
      toast('Plex desconectado. Tu lista se queda como estaba.');
      refreshPlexSettings();
    });
  }
}

async function runPlexSync() {
  const button = $('#plex-sync');
  if (button) {
    button.disabled = true;
    button.textContent = 'Sincronizando…';
  }
  try {
    const cache = await syncPlexOnce((message) => plexMessage(loadingHTML(message)));
    state.homeCache = null;
    refreshPlexSettings();
    plexMessage('<div class="ok-box">Sincronización terminada: ' + cache.length +
      ' títulos de tu Plex en caché local. Busca el distintivo «En tu Plex» en las tarjetas y fichas.</div>');
    toast('Plex sincronizado: ' + cache.length + ' títulos.');
  } catch (err) {
    refreshPlexSettings();
    if (!getPlex().lastError) plexMessage(errorHTML(err.message));
  }
}

async function startPlexPinFlow() {
  const box = $('#plex-pin-box');
  const button = $('#plex-connect-pin');
  if (state.plexPinTimer) {
    clearInterval(state.plexPinTimer);
    state.plexPinTimer = null;
  }
  if (button) button.disabled = true;
  if (box) box.innerHTML = loadingHTML('Pidiendo un código a plex.tv…');
  try {
    // Sin strong: Plex devuelve el código corto de 4 caracteres que
    // acepta plex.tv/link (con strong=true devuelve uno largo de ~24).
    const pin = await plexTvFetch('/api/v2/pins', '', 'POST');
    if (!pin.id || !pin.code) throw new Error('plex.tv no devolvió un código válido. Reinténtalo.');
    const expiresAt = pin.expiresAt ? new Date(pin.expiresAt).getTime() : Date.now() + 15 * 60 * 1000;
    if (box) {
      box.innerHTML = '<p>Abre <a href="https://plex.tv/link" target="_blank" rel="noopener">plex.tv/link</a> ' +
        'con tu cuenta de Plex y escribe este código:</p>' +
        '<div class="pin-code">' + esc(pin.code) + '</div>' +
        '<p class="muted" id="plex-pin-status">Esperando a que autorices el código… caduca en unos minutos.</p>' +
        '<button class="btn secondary small-btn" type="button" id="plex-pin-cancel">Cancelar</button>';
      const cancel = $('#plex-pin-cancel');
      if (cancel) {
        cancel.addEventListener('click', () => {
          if (state.plexPinTimer) clearInterval(state.plexPinTimer);
          state.plexPinTimer = null;
          refreshPlexSettings();
        });
      }
    }
    state.plexPinTimer = setInterval(async () => {
      try {
        if (Date.now() > expiresAt) {
          clearInterval(state.plexPinTimer);
          state.plexPinTimer = null;
          if (box) box.innerHTML = errorHTML('El código de Plex ha caducado. Pulsa «Conectar con Plex» para pedir uno nuevo.');
          if (button) button.disabled = false;
          return;
        }
        const checked = await plexTvFetch('/api/v2/pins/' + encodeURIComponent(pin.id), '');
        if (checked.authToken) {
          clearInterval(state.plexPinTimer);
          state.plexPinTimer = null;
          const plex = getPlex();
          plex.accountToken = checked.authToken;
          savePlex(plex);
          const status = $('#plex-pin-status');
          if (status) status.textContent = 'Código autorizado. Buscando tus servidores Plex…';
          await loadPlexServers(checked.authToken);
        }
      } catch (err) {
        clearInterval(state.plexPinTimer);
        state.plexPinTimer = null;
        if (box) box.innerHTML = errorHTML(err.message);
        if (button) button.disabled = false;
      }
    }, 2000);
  } catch (err) {
    if (box) box.innerHTML = errorHTML(err.message);
    if (button) button.disabled = false;
  }
}

async function loadPlexServers(accountToken) {
  const box = $('#plex-pin-box');
  try {
    const resources = await plexTvFetch(
      '/api/v2/resources?includeHttps=1&includeRelay=1',
      accountToken
    );
    const servers = (Array.isArray(resources) ? resources : [])
      .filter((resource) => String(resource.provides || '').split(',').includes('server'))
      .map((resource) => ({
        name: resource.name || 'Plex',
        machineId: resource.clientIdentifier || '',
        accessToken: resource.accessToken || accountToken,
        owned: Boolean(resource.owned),
        connections: resource.connections || []
      }));
    if (!servers.length) {
      if (box) {
        box.innerHTML = errorHTML('Tu cuenta de Plex no tiene ningún servidor asociado. Instala Plex Media Server en tu NAS o PC, inicia sesión con la misma cuenta y vuelve a conectar.');
      }
      const button = $('#plex-connect-pin');
      if (button) button.disabled = false;
      return;
    }
    if (servers.length === 1) {
      await finishPlexServerChoice(servers[0]);
      return;
    }
    state.plexPendingServers = servers;
    if (box) {
      box.innerHTML = '<p>Elige tu servidor Plex:</p>' + servers.map((server, index) =>
        '<button class="server-option" type="button" data-plex-server="' + index + '">' +
        '<strong>' + esc(server.name) + '</strong>' +
        '<span class="muted"> · ' + (server.owned ? 'tuyo' : 'compartido contigo') + '</span></button>'
      ).join('');
      $$('[data-plex-server]', box).forEach((button) => {
        button.addEventListener('click', () => {
          finishPlexServerChoice(state.plexPendingServers[Number(button.dataset.plexServer)]);
        });
      });
    }
  } catch (err) {
    if (box) box.innerHTML = errorHTML(err.message);
    const button = $('#plex-connect-pin');
    if (button) button.disabled = false;
  }
}

async function finishPlexServerChoice(server) {
  const box = $('#plex-pin-box');
  if (box) box.innerHTML = loadingHTML('Conectando con «' + server.name + '» por la mejor dirección disponible…');
  try {
    await connectPlexServer(server);
    state.plexPendingServers = null;
    toast('Plex conectado. Sincronizando biblioteca…');
    refreshPlexSettings();
    await runPlexSync();
  } catch (err) {
    if (box) box.innerHTML = errorHTML(err.message);
    const button = $('#plex-connect-pin');
    if (button) button.disabled = false;
  }
}

function bindDataSettings() {
  const exportButton = $('#export-data');
  if (exportButton) {
    exportButton.addEventListener('click', () => {
      const payload = {
        app: 'series-peliculas-pwa',
        version: APP_VERSION,
        exportedAt: new Date().toISOString(),
        library: getLibrary(),
        watchedEpisodes: getWatched()
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'series-peliculas-copia.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Copia JSON descargada (sin tokens).');
    });
  }

  const importInput = $('#import-data-file');
  if (importInput) {
    importInput.addEventListener('change', async () => {
      const file = importInput.files && importInput.files[0];
      const message = $('#data-message');
      if (!file) return;
      try {
        const text = await file.text();
        const payload = JSON.parse(text);
        if (!payload || typeof payload !== 'object' || !payload.library || typeof payload.library !== 'object') {
          throw new Error('El archivo no parece una copia de Visto y No Visto.');
        }
        saveLibrary(payload.library);
        saveWatched(payload.watchedEpisodes && typeof payload.watchedEpisodes === 'object' ? payload.watchedEpisodes : {});
        state.homeCache = null;
        const count = Object.keys(payload.library).length;
        if (message) {
          message.innerHTML = '<div class="ok-box">Copia importada: ' + count + ' títulos en tu lista, con su progreso.</div>';
        }
        toast('Copia importada: ' + count + ' títulos.');
      } catch (err) {
        if (message) message.innerHTML = errorHTML('No se pudo importar: ' + err.message);
      } finally {
        importInput.value = '';
      }
    });
  }
}

/* ---------------- Navegación, actualización y arranque ---------------- */

function updateNav() {
  $$('.bottom-nav [data-nav]').forEach((button) => {
    const active = button.dataset.nav === (SWIPE_TABS.includes(state.view) ? state.view : state.lastTab);
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}

function goTo(viewName, back) {
  rememberTab();
  if (!back) seenList.limit = SEEN_PAGE;
  if (viewName !== state.view) $('#view').innerHTML = ''; // no hereda la posición de otro menú
  state.view = viewName;
  state.detail = null;
  state.episode = null;
  state.person = null;
  state.trail = [];
  render();
  startTab(viewName, back);
}

function render() {
  updateNav();
  const view = $('#view');
  view.style.paddingBottom = '';
  const locked = needsAuth();
  document.body.classList.toggle('auth-mode', locked);
  /* En Ajustes no se muestra el botón flotante de calendario; si el
     calendario estuviera abierto al pasar a Ajustes, se cierra y se
     restaura el desplazamiento (closeCalendar desbloquea el fondo). */
  const inSettings = !locked && state.view === 'settings';
  document.body.classList.toggle('settings-mode', inSettings);
  /* En Descubrir, calendario, buscar y filtro van agrupados en un
     botón flotante que los despliega en vertical; al salir, el
     grupo se repliega y se cierran búsqueda y filtro flotantes
     (la búsqueda y el filtro se conservan para cuando vuelva). */
  const inDiscover = !locked && state.view === 'discover';
  document.body.classList.toggle('discover-mode', inDiscover);
  if (!inDiscover && typeof closeSearchBar === 'function') closeSearchBar();
  if (!inDiscover && typeof closeFilterPanel === 'function') closeFilterPanel();
  if (!inDiscover && typeof closeFabGroup === 'function') closeFabGroup();
  if (inSettings) {
    const overlay = $('#calendar-overlay');
    if (overlay && !overlay.hidden && typeof closeCalendar === 'function') closeCalendar();
  }
  if (locked) {
    renderAuth(view);
    return;
  }
  maybeAutoSyncPlex();
  if (state.view === 'movies') renderMovies(view);
  else if (state.view === 'discover') renderDiscover(view);
  else if (state.view === 'settings') renderSettings(view);
  else if (state.view === 'detail' && state.detail && state.detail.data) renderDetail();
  else if (state.view === 'person' && people[state.person]) paintPerson();
  else if (state.view === 'episode' && state.episode) openEpisode(state.episode.id, state.episode.season, state.episode.number);
  else renderSeries(view);
}

async function fetchPublishedVersion() {
  try {
    const response = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!response.ok) return null;
    const data = await response.json();
    if (data && Number(data.versionNumber) > APP_VERSION_NUMBER) return data;
    return null;
  } catch (err) {
    return null;
  }
}

function showUpdateBanner(published) {
  const dismissed = localStorage.getItem(LS.dismissedUpdate);
  if (dismissed === String(published.versionNumber)) return;
  state.updateVersion = published;
  const banner = $('#update-banner');
  $('#update-banner-text').textContent =
    'Hay una versión nueva (' + (published.version || ('v' + published.versionNumber)) +
    '). Tú tienes la ' + APP_VERSION + '. Tu lista y tu progreso se conservan.';
  banner.hidden = false;
}

// Espera a que termine de instalarse el service worker nuevo (máximo 10 s).
function waitForInstalled(worker) {
  return new Promise((resolve) => {
    if (!worker || worker.state !== 'installing') return resolve();
    const timer = setTimeout(resolve, 10000);
    worker.addEventListener('statechange', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

async function applyUpdate() {
  const registration = state.swRegistration;
  const targetVersion = state.updateVersion ? String(state.updateVersion.versionNumber) : 'next';
  sessionStorage.setItem('sp_reloading_for_version', targetVersion);
  if (registration) {
    try {
      await registration.update();
    } catch (err) { /* seguimos con el worker en espera si lo hay */ }
    await waitForInstalled(registration.installing);
    if (registration.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
      return;
    }
  }
  // Sin service worker en espera: se renueva la página saltándose la caché.
  sessionStorage.removeItem('sp_reloading_for_version');
  try {
    await fetch('./', { cache: 'reload' });
  } catch (err) { /* sin conexión: la recarga usará la copia guardada */ }
  window.location.reload();
}

async function checkForUpdates(manual) {
  const message = $('#update-message');
  const button = $('#check-update');
  if (manual && button) {
    button.disabled = true;
    button.textContent = 'Comprobando…';
  }
  try {
    if (state.swRegistration) {
      try {
        await state.swRegistration.update();
      } catch (err) { /* la comprobación de versión sigue abajo */ }
    }
    const published = await fetchPublishedVersion();
    if (published) {
      localStorage.removeItem(LS.dismissedUpdate);
      showUpdateBanner(published);
      if (manual && message) {
        message.innerHTML = '<div class="notice">Hay una versión nueva (' +
          esc(published.version || ('v' + published.versionNumber)) +
          '). Pulsa «Actualizar» en el aviso superior.</div>';
      }
    } else if (manual && message) {
      message.innerHTML = '<div class="ok-box">Ya tienes la última versión (' + APP_VERSION + ').</div>';
    }
  } finally {
    if (manual && button && button.isConnected) {
      button.disabled = false;
      button.textContent = 'Buscar actualización';
    }
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then((registration) => {
    state.swRegistration = registration;
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', async () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          const published = await fetchPublishedVersion();
          if (published) showUpdateBanner(published);
        }
      });
    });
    // Comprobación silenciosa al abrir: solo avisa si la publicada es más nueva.
    checkForUpdates(false);
  }).catch(() => {
    // Sin service worker la app sigue funcionando en el navegador.
  });

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    if (!sessionStorage.getItem('sp_reloading_for_version')) return;
    reloading = true;
    sessionStorage.removeItem('sp_reloading_for_version');
    window.location.reload();
  });
}

document.addEventListener('click', (event) => {
  const synopsisButton = event.target.closest('[data-synopsis-toggle]');
  if (synopsisButton) {
    const box = synopsisButton.closest('.synopsis');
    const open = box.classList.toggle('open');
    synopsisButton.setAttribute('aria-expanded', String(open));
    synopsisButton.setAttribute('aria-label', open ? 'Contraer la sinopsis' : 'Desplegar la sinopsis');
    synopsisButton.title = open ? 'Contraer la sinopsis' : 'Desplegar la sinopsis';
    return;
  }
  const hideButton = event.target.closest('[data-plex-hide]');
  if (hideButton && state.detail && state.detail.data) {
    const hide = hideButton.dataset.plexHide === '1';
    setPlexHidden(state.detail.type, state.detail.id, hide);
    toast(hide ? 'Etiqueta de Plex quitada.' : 'La etiqueta vuelve a aparecer.');
    const top = getScrollY();
    renderDetail();
    if (state.detail.type === 'tv') renderSeasonEpisodes();
    else loadPlexMovieFile();
    setScrollY(top);
    return;
  }
  const navButton = event.target.closest('[data-nav]');
  if (navButton) {
    goTo(navButton.dataset.nav);
    return;
  }
  const navGo = event.target.closest('[data-nav-go]');
  if (navGo) {
    if (navGo.dataset.navGo === 'back') goBack();
    else goTo(navGo.dataset.navGo);
    return;
  }
  const episodeCard = event.target.closest('[data-open-episode]');
  if (episodeCard && !event.target.closest('.check-button') && !event.target.closest('[data-synopsis-toggle]')) {
    openEpisode(episodeCard.dataset.id, episodeCard.dataset.season, episodeCard.dataset.episode);
    return;
  }
  const personCard = event.target.closest('[data-open-person]');
  if (personCard) {
    openPerson(personCard.dataset.openPerson);
    return;
  }
  const detailButton = event.target.closest('[data-open-detail]');
  if (detailButton) {
    openDetail(detailButton.dataset.type, detailButton.dataset.id, detailButton.dataset.season);
    return;
  }
  const actionButton = event.target.closest('[data-action]');
  if (actionButton) {
    const action = actionButton.dataset.action;
    if (action === 'retry-home') {
      state.homeCache = null;
      paintDiscover();
    } else if (action === 'retry-search') {
      runSearch();
    } else if (action === 'retry-detail' && state.detail) {
      openDetail(state.detail.type, state.detail.id);
    } else if (action === 'retry-person') {
      openPerson(state.person);
    } else if (action === 'episode-back') {
      leaveEpisode();
    } else if (action === 'retry-episode' && state.episode) {
      openEpisode(state.episode.id, state.episode.season, state.episode.number);
    } else if (action === 'retry-season' && state.detail) {
      loadSeason(state.detail.season || 1);
    }
  }
});

document.addEventListener('DOMContentLoaded', () => {
  // Versiones anteriores guardaban un token de TMDB por usuario; ya no hace falta.
  try { localStorage.removeItem('sp_tmdb_token'); } catch (err) { /* sin almacenamiento */ }
  const applyButton = $('#update-apply');
  if (applyButton) applyButton.addEventListener('click', applyUpdate);
  const dismissButton = $('#update-dismiss');
  if (dismissButton) {
    dismissButton.addEventListener('click', () => {
      if (state.updateVersion) {
        localStorage.setItem(LS.dismissedUpdate, String(state.updateVersion.versionNumber));
      }
      $('#update-banner').hidden = true;
    });
  }
  registerServiceWorker();
  startAccount();
  startPlexAutoSync();
});
