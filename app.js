'use strict';

/* Visto y No Visto v4
   PWA sin compilación: TMDB como catálogo y Plex como biblioteca propia.
   Sin sesión todo vive en localStorage; con sesión, Mi lista y el progreso
   se sincronizan con Supabase. Los tokens de TMDB/Plex nunca se sincronizan. */

const APP_VERSION = 'v4';
const APP_VERSION_NUMBER = 4;
const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p/';
const PLEX_TV = 'https://plex.tv';

const LS = {
  tmdbToken: 'sp_tmdb_token',
  library: 'sp_library',
  watched: 'sp_watched_episodes',
  plex: 'sp_plex',
  dismissedUpdate: 'sp_dismissed_update',
  supabaseSession: 'sp_supabase_session',
  syncState: 'sp_sync_state',
  syncTombstones: 'sp_sync_tombstones'
};

const STATUS_LABELS = {
  want: 'Quiero verla',
  watching: 'Viendo',
  watched: 'Vista'
};

const state = {
  view: 'home',
  detail: null, // { type, id, data, season, episodes, plexEpisodes }
  searchType: 'all',
  searchQuery: '',
  libraryType: 'all',
  libraryStatus: 'all',
  homeCache: null,
  homeFilter: 'all',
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

function writeJSON(key, value) {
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
  writeJSON(LS.library, library);
  scheduleSyncPush();
}

function libraryKey(type, id) {
  return type + ':' + id;
}

function getLibraryEntry(type, id) {
  return getLibrary()[libraryKey(type, id)] || null;
}

function upsertLibraryEntry(type, item, changes) {
  const library = getLibrary();
  const key = libraryKey(type, item.id);
  const previous = library[key] || {};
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
  clearLibraryTombstone(key);
  saveLibrary(library);
  return library[key];
}

function removeLibraryEntry(type, id) {
  const library = getLibrary();
  const key = libraryKey(type, id);
  delete library[key];
  recordLibraryTombstone(key);
  saveLibrary(library);
}

function getWatched() {
  return readJSON(LS.watched, {});
}

function saveWatched(watched) {
  writeJSON(LS.watched, watched);
  scheduleSyncPush();
}

function episodeKey(season, episode) {
  return season + ':' + episode;
}

function isEpisodeWatched(showId, season, episode) {
  const watched = getWatched();
  const show = watched[libraryKey('tv', showId)] || {};
  return Boolean(show[episodeKey(season, episode)]);
}

function setEpisodeWatched(showId, season, episode, watchedFlag) {
  const watched = getWatched();
  const key = libraryKey('tv', showId);
  if (!watched[key]) watched[key] = {};
  if (watchedFlag) {
    watched[key][episodeKey(season, episode)] = Date.now();
    clearEpisodeTombstone(key, episodeKey(season, episode));
  } else {
    delete watched[key][episodeKey(season, episode)];
    recordEpisodeTombstone(key, episodeKey(season, episode));
  }
  saveWatched(watched);
}

function watchedCountForShow(showId) {
  const watched = getWatched();
  return Object.keys(watched[libraryKey('tv', showId)] || {}).length;
}

/* ---------------- Cuenta y sincronización (Supabase) ----------------
   Proyecto Supabase propio de la app (seriesapp), separado del de la app de la
   compra, con su tabla series_user_data ya creada. La clave
   publicable es pública por diseño: el acceso real lo controla RLS,
   cada usuario solo puede leer y escribir su propia fila.
   Se sincronizan SOLO Mi lista (sp_library) y el progreso de episodios
   (sp_watched_episodes), más las marcas de borrado. Nunca viajan los
   tokens de TMDB/Plex ni la caché de Plex. Sin sesión, todo sigue en
   local igual que en la v1. */

const SUPABASE_URL = 'https://vibnnllkctaawmhtnotf.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_cXRD3Ku1sEnfqYfUDIScdQ_DK7GMKEr';
const SYNC_TABLE = 'series_user_data';
const STATUS_RANK = { want: 1, watching: 2, watched: 3 };

let syncApplyingRemote = false;
let syncPushTimer = null;
let syncInFlight = false;
let syncQueued = false;

function getSyncSession() {
  const session = readJSON(LS.supabaseSession, null);
  return session && session.access_token && session.user && session.user.id ? session : null;
}

function saveSyncSession(session) {
  if (session) writeJSON(LS.supabaseSession, session);
  else localStorage.removeItem(LS.supabaseSession);
}

function getSyncState() {
  return Object.assign({ lastSync: 0, dirty: false, lastError: '' }, readJSON(LS.syncState, {}));
}

function saveSyncState(patch) {
  writeJSON(LS.syncState, Object.assign(getSyncState(), patch || {}));
}

function getTombstones() {
  const raw = readJSON(LS.syncTombstones, {});
  return {
    library: raw && typeof raw.library === 'object' && raw.library ? raw.library : {},
    episodes: raw && typeof raw.episodes === 'object' && raw.episodes ? raw.episodes : {}
  };
}

function saveTombstones(tombstones) {
  writeJSON(LS.syncTombstones, tombstones);
}

function recordLibraryTombstone(key) {
  const tombstones = getTombstones();
  tombstones.library[key] = Date.now();
  saveTombstones(tombstones);
}

function clearLibraryTombstone(key) {
  const tombstones = getTombstones();
  if (tombstones.library[key]) {
    delete tombstones.library[key];
    saveTombstones(tombstones);
  }
}

function recordEpisodeTombstone(showKey, epKey) {
  const tombstones = getTombstones();
  if (!tombstones.episodes[showKey]) tombstones.episodes[showKey] = {};
  tombstones.episodes[showKey][epKey] = Date.now();
  saveTombstones(tombstones);
}

function clearEpisodeTombstone(showKey, epKey) {
  const tombstones = getTombstones();
  if (tombstones.episodes[showKey] && tombstones.episodes[showKey][epKey]) {
    delete tombstones.episodes[showKey][epKey];
    saveTombstones(tombstones);
  }
}

/* Datos que viajan a Supabase: solo lista, progreso y borrados. */
function collectSyncData() {
  return {
    v: 1,
    library: getLibrary(),
    watchedEpisodes: getWatched(),
    tombstones: getTombstones(),
    updatedAt: Date.now()
  };
}

function normalizeSyncData(data) {
  const source = data && typeof data === 'object' ? data : {};
  const tombstones = source.tombstones && typeof source.tombstones === 'object' ? source.tombstones : {};
  return {
    v: 1,
    library: source.library && typeof source.library === 'object' ? source.library : {},
    watchedEpisodes: source.watchedEpisodes && typeof source.watchedEpisodes === 'object' ? source.watchedEpisodes : {},
    tombstones: {
      library: tombstones.library && typeof tombstones.library === 'object' ? tombstones.library : {},
      episodes: tombstones.episodes && typeof tombstones.episodes === 'object' ? tombstones.episodes : {}
    },
    updatedAt: Number(source.updatedAt) || 0
  };
}

function mergeLibraryEntry(local, remote) {
  if (!local) return Object.assign({}, remote);
  if (!remote) return Object.assign({}, local);
  const localTime = Number(local.updatedAt) || 0;
  const remoteTime = Number(remote.updatedAt) || 0;
  let winner;
  if (localTime !== remoteTime) {
    winner = localTime > remoteTime ? local : remote;
  } else {
    // Sin marca de tiempo útil: gana el estado más avanzado.
    winner = (STATUS_RANK[local.status] || 0) >= (STATUS_RANK[remote.status] || 0) ? local : remote;
  }
  const other = winner === local ? remote : local;
  return Object.assign({}, other, winner, {
    title: winner.title || other.title || '',
    poster: winner.poster || other.poster || '',
    year: winner.year || other.year || '',
    favorite: Boolean(local.favorite || remote.favorite),
    addedAt: Math.min(Number(local.addedAt) || Infinity, Number(remote.addedAt) || Infinity) === Infinity
      ? (winner.addedAt || Date.now())
      : Math.min(Number(local.addedAt) || Infinity, Number(remote.addedAt) || Infinity),
    updatedAt: Math.max(localTime, remoteTime)
  });
}

/* Fusión en unión, sin perder datos de ningún dispositivo. Los borrados
   solo ganan si son posteriores al último cambio del título/episodio. */
function mergeSyncData(localRaw, remoteRaw) {
  const local = normalizeSyncData(localRaw);
  const remote = normalizeSyncData(remoteRaw);
  const merged = normalizeSyncData({});

  const libraryKeys = new Set(Object.keys(local.library).concat(Object.keys(remote.library)));
  libraryKeys.forEach((key) => {
    merged.library[key] = mergeLibraryEntry(local.library[key], remote.library[key]);
  });

  const showKeys = new Set(Object.keys(local.watchedEpisodes).concat(Object.keys(remote.watchedEpisodes)));
  showKeys.forEach((showKey) => {
    const episodes = {};
    const localEpisodes = local.watchedEpisodes[showKey] || {};
    const remoteEpisodes = remote.watchedEpisodes[showKey] || {};
    new Set(Object.keys(localEpisodes).concat(Object.keys(remoteEpisodes))).forEach((epKey) => {
      episodes[epKey] = Math.max(Number(localEpisodes[epKey]) || 0, Number(remoteEpisodes[epKey]) || 0);
    });
    if (Object.keys(episodes).length) merged.watchedEpisodes[showKey] = episodes;
  });

  // Marcas de borrado: se quedan las más recientes de cada lado.
  [local.tombstones, remote.tombstones].forEach((tombstones) => {
    Object.keys(tombstones.library).forEach((key) => {
      merged.tombstones.library[key] = Math.max(
        Number(merged.tombstones.library[key]) || 0, Number(tombstones.library[key]) || 0);
    });
    Object.keys(tombstones.episodes).forEach((showKey) => {
      if (!merged.tombstones.episodes[showKey]) merged.tombstones.episodes[showKey] = {};
      Object.keys(tombstones.episodes[showKey] || {}).forEach((epKey) => {
        merged.tombstones.episodes[showKey][epKey] = Math.max(
          Number(merged.tombstones.episodes[showKey][epKey]) || 0,
          Number(tombstones.episodes[showKey][epKey]) || 0);
      });
    });
  });

  Object.keys(merged.tombstones.library).forEach((key) => {
    const entry = merged.library[key];
    if (entry && merged.tombstones.library[key] > (Number(entry.updatedAt) || 0)) {
      delete merged.library[key];
    } else if (entry) {
      delete merged.tombstones.library[key];
    }
  });
  Object.keys(merged.tombstones.episodes).forEach((showKey) => {
    Object.keys(merged.tombstones.episodes[showKey]).forEach((epKey) => {
      const watchedAt = merged.watchedEpisodes[showKey]
        ? Number(merged.watchedEpisodes[showKey][epKey]) || 0 : 0;
      if (watchedAt && merged.tombstones.episodes[showKey][epKey] > watchedAt) {
        delete merged.watchedEpisodes[showKey][epKey];
      } else if (watchedAt) {
        delete merged.tombstones.episodes[showKey][epKey];
      }
    });
    if (merged.watchedEpisodes[showKey] && !Object.keys(merged.watchedEpisodes[showKey]).length) {
      delete merged.watchedEpisodes[showKey];
    }
  });

  merged.updatedAt = Math.max(local.updatedAt, remote.updatedAt, Date.now());
  return merged;
}

function applySyncData(data) {
  const normalized = normalizeSyncData(data);
  syncApplyingRemote = true;
  try {
    writeJSON(LS.library, normalized.library);
    writeJSON(LS.watched, normalized.watchedEpisodes);
    saveTombstones(normalized.tombstones);
  } finally {
    syncApplyingRemote = false;
  }
  state.homeCache = null;
}

function syncErrorMessage(err) {
  const message = String((err && err.message) || err || '');
  if (/series_user_data|schema cache|does not exist|PGRST205|42P01/i.test(message)) {
    return 'Falta crear la tabla de sincronización en Supabase (series_user_data). Tus datos siguen guardados en este dispositivo.';
  }
  if (/invalid login credentials/i.test(message)) return 'Correo o contraseña incorrectos.';
  if (/email not confirmed/i.test(message)) return 'Confirma primero tu correo: te hemos enviado un enlace de confirmación.';
  if (/user already registered/i.test(message)) return 'Ese correo ya tiene cuenta. Inicia sesión en vez de crearla.';
  if (/password should be at least/i.test(message)) return 'La contraseña es demasiado corta (mínimo 6 caracteres).';
  if (/failed to fetch|network|load failed/i.test(message)) return 'Sin conexión con Supabase. Se reintentará solo cuando vuelva la conexión.';
  return message || 'No se pudo sincronizar. Tus datos siguen en este dispositivo.';
}

async function supabaseFetch(path, options) {
  const opts = options || {};
  const session = getSyncSession();
  const headers = Object.assign({
    apikey: SUPABASE_PUBLISHABLE_KEY,
    'Content-Type': 'application/json'
  }, opts.headers || {});
  if (!headers.Authorization) {
    headers.Authorization = 'Bearer ' + ((opts.useSession !== false && session && session.access_token) || SUPABASE_PUBLISHABLE_KEY);
  }
  let response;
  try {
    response = await fetch(SUPABASE_URL + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
    });
  } catch (err) {
    throw new Error('Sin conexión con Supabase. Se reintentará solo cuando vuelva la conexión.');
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }
  if (!response.ok) {
    const detail = (data && (data.msg || data.message || data.error_description || data.error)) || text || ('HTTP ' + response.status);
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return data;
}

function storeAuthResponse(data) {
  if (!data || !data.access_token || !data.user) return null;
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || '',
    expires_at: data.expires_at
      ? Number(data.expires_at) * 1000
      : Date.now() + (Number(data.expires_in) || 3600) * 1000,
    user: { id: data.user.id, email: data.user.email || '' }
  };
  saveSyncSession(session);
  return session;
}

async function ensureFreshSession() {
  const session = getSyncSession();
  if (!session) return null;
  if (session.expires_at && session.expires_at - Date.now() > 60000) return session;
  if (!session.refresh_token) {
    saveSyncSession(null);
    return null;
  }
  try {
    const data = await supabaseFetch('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      useSession: false,
      body: { refresh_token: session.refresh_token }
    });
    return storeAuthResponse(data) || session;
  } catch (err) {
    if (err.status === 400 || err.status === 401) {
      saveSyncSession(null);
      saveSyncState({ lastError: 'La sesión ha caducado. Inicia sesión otra vez para seguir sincronizando.' });
      refreshAccountSettings();
      return null;
    }
    throw err;
  }
}

async function pullSyncData() {
  const session = await ensureFreshSession();
  if (!session) return null;
  const rows = await supabaseFetch(
    '/rest/v1/' + SYNC_TABLE + '?select=data,updated_at&user_id=eq.' + encodeURIComponent(session.user.id));
  return Array.isArray(rows) && rows.length ? rows[0].data : null;
}

async function pushSyncData(data) {
  const session = await ensureFreshSession();
  if (!session) return false;
  await supabaseFetch('/rest/v1/' + SYNC_TABLE + '?on_conflict=user_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: [{
      user_id: session.user.id,
      data: data || collectSyncData(),
      updated_at: new Date().toISOString()
    }]
  });
  return true;
}

/* Pull + fusión en unión + push del resultado. */
async function syncNow(manual) {
  if (!getSyncSession()) return false;
  if (syncInFlight) {
    syncQueued = true;
    return false;
  }
  syncInFlight = true;
  refreshAccountSettings();
  try {
    const remote = await pullSyncData();
    if (!getSyncSession()) return false;
    const merged = mergeSyncData(collectSyncData(), remote || {});
    applySyncData(merged);
    const stripTime = (data) => {
      const copy = normalizeSyncData(data);
      delete copy.updatedAt;
      return JSON.stringify(copy);
    };
    if (!remote || getSyncState().dirty || stripTime(merged) !== stripTime(remote)) {
      await pushSyncData(merged);
    }
    saveSyncState({ lastSync: Date.now(), dirty: false, lastError: '' });
    if (manual) toast('Sincronización terminada.');
    if (state.view === 'library' || state.view === 'home') render();
    return true;
  } catch (err) {
    saveSyncState({ dirty: true, lastError: syncErrorMessage(err) });
    if (manual) toast(syncErrorMessage(err));
    return false;
  } finally {
    syncInFlight = false;
    refreshAccountSettings();
    if (syncQueued) {
      syncQueued = false;
      scheduleSyncPush(400);
    }
  }
}

function scheduleSyncPush(delay) {
  if (syncApplyingRemote || !getSyncSession()) return;
  saveSyncState({ dirty: true });
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(() => { syncNow(false); }, delay === undefined ? 1500 : delay);
}

async function signInWithPassword(email, password) {
  const data = await supabaseFetch('/auth/v1/token?grant_type=password', {
    method: 'POST',
    useSession: false,
    body: { email: email, password: password }
  });
  return storeAuthResponse(data);
}

async function signUpWithPassword(email, password) {
  const data = await supabaseFetch('/auth/v1/signup', {
    method: 'POST',
    useSession: false,
    body: { email: email, password: password }
  });
  return storeAuthResponse(data); // null si hay que confirmar el correo
}

function signInWithGoogle() {
  const redirectTo = window.location.origin + window.location.pathname;
  window.location.href = SUPABASE_URL + '/auth/v1/authorize?provider=google&redirect_to=' +
    encodeURIComponent(redirectTo);
}

async function signOutSync() {
  try {
    await supabaseFetch('/auth/v1/logout', { method: 'POST', body: {} });
  } catch (err) { /* cerrar en local aunque falle la red */ }
  saveSyncSession(null);
  saveSyncState({ dirty: false, lastError: '' });
}

/* Vuelta del OAuth de Google: la sesión viene en el fragmento (#...). */
async function handleOAuthRedirect() {
  if (!window.location.hash || window.location.hash.length < 2) return false;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const error = params.get('error_description') || params.get('error');
  if (error) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    saveSyncState({ lastError: 'No se pudo entrar con Google: ' + error });
    return false;
  }
  const accessToken = params.get('access_token');
  if (!accessToken) return false;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  try {
    const response = await fetch(SUPABASE_URL + '/auth/v1/user', {
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: 'Bearer ' + accessToken
      }
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const user = await response.json();
    storeAuthResponse({
      access_token: accessToken,
      refresh_token: params.get('refresh_token') || '',
      expires_in: Number(params.get('expires_in')) || 3600,
      user: user
    });
    toast('Sesión iniciada. Sincronizando tu lista y tu progreso…');
    return true;
  } catch (err) {
    saveSyncState({ lastError: 'No se pudo completar el inicio de sesión con Google. Prueba con correo y contraseña.' });
    return false;
  }
}

function accountSettingsHTML() {
  const session = getSyncSession();
  const syncState = getSyncState();
  if (!session) {
    return '<p class="muted">Inicia sesión para sincronizar Mi lista, favoritas y progreso entre tu iPhone y el ordenador. ' +
      'Es una cuenta propia de Visto y No Visto, separada de la app de la compra. Sin sesión, todo sigue guardado solo en este dispositivo.</p>' +
      '<form id="account-form">' +
        '<label class="field"><span>Correo</span>' +
        '<input id="account-email" type="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="tu@correo.es"></label>' +
        '<label class="field"><span>Contraseña</span>' +
        '<input id="account-password" type="password" autocomplete="current-password" placeholder="Tu contraseña"></label>' +
        '<div class="actions">' +
          '<button class="btn" type="submit" id="account-signin">Iniciar sesión</button>' +
          '<button class="btn secondary" type="button" id="account-signup">Crear cuenta</button>' +
          '<button class="btn secondary" type="button" id="account-google">Continuar con Google</button>' +
        '</div>' +
        '<div id="account-message">' +
          (syncState.lastError ? errorHTML(syncState.lastError) : '') +
        '</div>' +
        '<p class="small muted">Con correo y contraseña funciona ya. Para «Continuar con Google» hay que añadir ' +
        'la dirección de esta app a las Redirect URLs de Supabase Auth (Authentication → URL Configuration); ' +
        'si aún no está añadida, Google devolverá un error y podrás entrar con correo.</p>' +
        '<p class="small muted">Solo se sincronizan Mi lista y tu progreso. Los tokens de TMDB y Plex nunca salen de este dispositivo.</p>' +
      '</form>';
  }
  const status = syncInFlight
    ? 'Sincronizando…'
    : syncState.dirty
      ? 'Cambios pendientes de subir' + (syncState.lastError ? ': ' + syncState.lastError : '.')
      : 'Todo sincronizado.';
  return '<div class="ok-box">Sesión iniciada como <strong>' + esc(session.user.email || 'tu cuenta') + '</strong>' +
    '<br><span class="small">' + esc(status) + '</span>' +
    '<br><span class="small">Última sincronización: ' + esc(syncState.lastSync ? formatDateTime(syncState.lastSync) : 'nunca') + '</span></div>' +
    '<div class="actions">' +
      '<button class="btn" type="button" id="account-sync-now">Sincronizar ahora</button>' +
      '<button class="btn danger" type="button" id="account-signout">Cerrar sesión</button>' +
    '</div>' +
    '<div id="account-message"></div>' +
    '<p class="small muted">Cerrar sesión no borra tu lista ni tu progreso de este dispositivo; simplemente deja de sincronizar.</p>';
}

function refreshAccountSettings() {
  const box = typeof document !== 'undefined' ? $('#account-settings') : null;
  if (box) {
    box.innerHTML = accountSettingsHTML();
    bindAccountSettings();
  }
}

function accountMessage(html) {
  const box = $('#account-message');
  if (box) box.innerHTML = html;
}

function bindAccountSettings() {
  const form = $('#account-form');
  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const email = $('#account-email').value.trim();
      const password = $('#account-password').value;
      if (!email || !password) {
        accountMessage(errorHTML('Escribe tu correo y tu contraseña.'));
        return;
      }
      const button = $('#account-signin');
      if (button) { button.disabled = true; button.textContent = 'Entrando…'; }
      try {
        const session = await signInWithPassword(email, password);
        if (!session) throw new Error('No se pudo iniciar sesión.');
        saveSyncState({ lastError: '' });
        toast('Sesión iniciada. Sincronizando…');
        refreshAccountSettings();
        await syncNow(true);
      } catch (err) {
        accountMessage(errorHTML(syncErrorMessage(err)));
        if (button) { button.disabled = false; button.textContent = 'Iniciar sesión'; }
      }
    });
  }
  const signUpButton = $('#account-signup');
  if (signUpButton) {
    signUpButton.addEventListener('click', async () => {
      const email = $('#account-email').value.trim();
      const password = $('#account-password').value;
      if (!email || !password) {
        accountMessage(errorHTML('Escribe un correo y una contraseña para crear la cuenta.'));
        return;
      }
      signUpButton.disabled = true;
      signUpButton.textContent = 'Creando…';
      try {
        const session = await signUpWithPassword(email, password);
        if (session) {
          saveSyncState({ lastError: '' });
          toast('Cuenta creada. Sincronizando…');
          refreshAccountSettings();
          await syncNow(true);
        } else {
          accountMessage('<div class="ok-box">Cuenta creada. Revisa tu correo y pulsa el enlace de confirmación; después inicia sesión aquí.</div>');
          signUpButton.disabled = false;
          signUpButton.textContent = 'Crear cuenta';
        }
      } catch (err) {
        accountMessage(errorHTML(syncErrorMessage(err)));
        signUpButton.disabled = false;
        signUpButton.textContent = 'Crear cuenta';
      }
    });
  }
  const googleButton = $('#account-google');
  if (googleButton) googleButton.addEventListener('click', signInWithGoogle);

  const syncButton = $('#account-sync-now');
  if (syncButton) syncButton.addEventListener('click', () => syncNow(true));
  const signOutButton = $('#account-signout');
  if (signOutButton) {
    signOutButton.addEventListener('click', async () => {
      signOutButton.disabled = true;
      await signOutSync();
      toast('Sesión cerrada. Tus datos siguen en este dispositivo.');
      refreshAccountSettings();
    });
  }
}

async function initSync() {
  await handleOAuthRedirect();
  if (getSyncSession()) syncNow(false);
  setInterval(() => {
    if (getSyncSession() && document.visibilityState === 'visible') syncNow(false);
  }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getSyncSession()) syncNow(false);
  });
  window.addEventListener('online', () => {
    if (getSyncSession()) syncNow(false);
  });
}


/* ---------------- TMDB ---------------- */

function getTmdbToken() {
  return (localStorage.getItem(LS.tmdbToken) || '').trim();
}

function isTmdbV3Key(token) {
  return /^[a-f0-9]{32}$/i.test(token || '');
}

async function tmdbFetch(path, params) {
  const token = getTmdbToken();
  if (!token) {
    const err = new Error('Falta el token de TMDB. Añádelo en Ajustes.');
    err.code = 'NO_TOKEN';
    throw err;
  }
  const url = new URL(TMDB_BASE + path);
  const query = Object.assign({ language: 'es-ES' }, params || {});
  Object.keys(query).forEach((key) => {
    if (query[key] !== undefined && query[key] !== null && query[key] !== '') {
      url.searchParams.set(key, query[key]);
    }
  });
  const headers = { accept: 'application/json' };
  if (isTmdbV3Key(token)) {
    url.searchParams.set('api_key', token);
  } else {
    headers.Authorization = 'Bearer ' + token;
  }
  let response;
  try {
    response = await fetch(url.toString(), { headers: headers });
  } catch (err) {
    const networkError = new Error('Sin conexión con TMDB. Comprueba tu conexión a internet y reinténtalo.');
    networkError.code = 'NETWORK';
    throw networkError;
  }
  if (response.status === 401) {
    const err = new Error('Token de TMDB no válido. Revisa que hayas pegado el «API Read Access Token» completo en Ajustes.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (response.status === 429) {
    const err = new Error('TMDB ha limitado las peticiones por un momento (error 429). Espera unos segundos y reinténtalo.');
    err.code = 'RATE_LIMIT';
    throw err;
  }
  if (!response.ok) {
    const err = new Error('TMDB respondió con error ' + response.status + '. Reinténtalo en unos segundos.');
    err.code = 'HTTP_' + response.status;
    throw err;
  }
  return response.json();
}

async function testTmdbToken(token) {
  const previous = localStorage.getItem(LS.tmdbToken);
  localStorage.setItem(LS.tmdbToken, token);
  try {
    await tmdbFetch('/configuration');
  } catch (err) {
    if (previous) localStorage.setItem(LS.tmdbToken, previous);
    else localStorage.removeItem(LS.tmdbToken);
    throw err;
  }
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
    importWatched: true,
    writeBack: false
  };
}

function getPlex() {
  return Object.assign(defaultPlexState(), readJSON(LS.plex, {}));
}

function savePlex(plex) {
  writeJSON(LS.plex, plex);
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

async function plexFetch(uri, path, token, options) {
  const base = String(uri || '').replace(/\/+$/, '');
  const opts = options || {};
  let response;
  try {
    response = await fetchWithTimeout(base + path, {
      method: opts.method || 'GET',
      headers: plexHeaders(token)
    }, opts.timeoutMs || 12000);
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

function plexCacheIndex() {
  const plex = getPlex();
  const byTmdb = {};
  const byTitleYear = {};
  (plex.cache || []).forEach((item) => {
    if (item.guids && item.guids.tmdb) byTmdb[item.type + ':' + item.guids.tmdb] = item;
    byTitleYear[item.type + ':' + normalizeTitle(item.title) + ':' + (item.year || '')] = item;
  });
  return { byTmdb: byTmdb, byTitleYear: byTitleYear };
}

function findPlexMatch(type, tmdbId, title, year) {
  const index = plexCacheIndex();
  const exact = index.byTmdb[type + ':' + tmdbId];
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
  const plex = getPlex();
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
        accessToken: serverCandidate.accessToken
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
  if (!plex.sections.length) await loadPlexSections();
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
      guids: parsePlexGuids(item)
    }));
  } catch (err) {
    continueWatching = [];
  }

  const updated = getPlex();
  updated.cache = cache;
  updated.continueWatching = continueWatching;
  updated.lastSync = Date.now();
  savePlex(updated);

  if (updated.importWatched) {
    await importPlexWatched(cache, onProgress);
  }
  return cache;
}

async function importPlexWatched(cache, onProgress) {
  const library = getLibrary();
  const watched = getWatched();
  const showsToFetch = [];

  cache.forEach((item) => {
    const tmdbId = item.guids && item.guids.tmdb;
    if (!tmdbId) return;
    const key = libraryKey(item.type, tmdbId);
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
        updatedAt: Date.now()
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
        updatedAt: Date.now()
      });
    }
  });
  saveLibrary(library);

  const plex = getPlex();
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
    saveWatched(watched);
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
  return plexMetadataArray(payload).map((item) => ({
    ratingKey: String(item.ratingKey),
    title: item.title || '',
    season: item.parentIndex !== undefined ? Number(item.parentIndex) : null,
    episode: item.index !== undefined ? Number(item.index) : null,
    viewCount: item.viewCount || 0,
    viewOffset: item.viewOffset || 0,
    lastViewedAt: item.lastViewedAt || 0,
    duration: item.duration || 0
  }));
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
  return '<button class="poster-card" type="button" data-open-detail data-type="' + type + '" data-id="' + item.id + '">' +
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

function setupHTML() {
  return '<section class="card">' +
    '<h2>Conecta TMDB para empezar</h2>' +
    '<p>Visto y No Visto usa <strong>TMDB</strong> como catálogo: títulos, pósteres, sinopsis, temporadas, episodios y dónde ver cada cosa en España. Para cargar datos reales necesitas tu token gratuito de TMDB. Sin token no hay catálogo de mentira: solo esta pantalla y tu lista local.</p>' +
    '<ol class="setup-steps">' +
      '<li>Crea una cuenta gratuita en <a href="https://www.themoviedb.org/signup" target="_blank" rel="noopener">themoviedb.org</a> (mejor desde el ordenador, el registro de la API no está optimizado para móvil).</li>' +
      '<li>Entra en tu cuenta → <strong>Ajustes</strong> → <strong>API</strong> y solicita acceso como desarrollador para uso personal.</li>' +
      '<li>Copia el <strong>API Read Access Token</strong> (el texto largo) y pégalo aquí abajo o en Ajustes. También vale la clave API v3 de 32 caracteres.</li>' +
    '</ol>' +
    '<form id="tmdb-setup-form">' +
      '<label class="field"><span>API Read Access Token de TMDB</span>' +
      '<input id="tmdb-setup-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Pega tu token de TMDB"></label>' +
      '<button class="btn" type="submit">Guardar y cargar el catálogo</button>' +
      '<p class="small muted">El token se guarda solo en este navegador y solo se envía a api.themoviedb.org. Nunca lo compartas ni lo subas a GitHub.</p>' +
      '<div id="tmdb-setup-error"></div>' +
    '</form>' +
  '</section>' +
  '<section class="card"><h2>Tu lista sigue aquí</h2>' +
  '<p class="muted">Aunque no conectes TMDB, puedes ver lo que ya tengas guardado en «Mi lista» y conectar tu Plex en Ajustes.</p>' +
  '<button class="btn secondary" type="button" data-nav-go="library">Ir a Mi lista</button></section>';
}

function bindSetupForm() {
  const form = $('#tmdb-setup-form');
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = $('#tmdb-setup-token').value.trim();
    const errorBox = $('#tmdb-setup-error');
    if (!token) {
      errorBox.innerHTML = errorHTML('Pega primero tu token de TMDB.');
      return;
    }
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = 'Comprobando token…';
    try {
      await testTmdbToken(token);
      toast('Token de TMDB guardado. Cargando catálogo…');
      state.homeCache = null;
      render();
    } catch (err) {
      errorBox.innerHTML = errorHTML(err.message);
      button.disabled = false;
      button.textContent = 'Guardar y cargar el catálogo';
    }
  });
}

function homeTopHTML() {
  const chips = [
    ['all', 'Todo'],
    ['tv', 'Series'],
    ['movie', 'Películas'],
    ['plex', 'En mi Plex']
  ];
  return '<button class="home-search" type="button" data-nav-go="search" aria-label="Buscar series y películas">' +
      '<span aria-hidden="true">⌕</span><span>Buscar series y películas…</span></button>' +
    '<div class="filter-chips" role="group" aria-label="Filtrar inicio">' +
      chips.map((chip) =>
        '<button type="button" data-home-filter="' + chip[0] + '" class="' +
        (state.homeFilter === chip[0] ? 'active' : '') + '">' + chip[1] + '</button>'
      ).join('') +
    '</div>';
}

function bindHomeTop() {
  $$('[data-home-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      state.homeFilter = button.dataset.homeFilter;
      if (state.homeCache) {
        $('#view').innerHTML = homeHTML(state.homeCache);
        bindHomeTop();
        hydrateContinueWatching();
        hydratePlexCardThumbs();
      }
    });
  });
  const addButton = $('[data-hero-add]');
  if (addButton) {
    addButton.addEventListener('click', () => {
      const type = addButton.dataset.heroAdd;
      const id = Number(addButton.dataset.id);
      const item = (state.homeCache && state.homeCache.trending || []).find((candidate) => candidate.id === id);
      if (!item) return;
      const existing = getLibraryEntry(type, id);
      if (!existing) {
        upsertLibraryEntry(type, item, { status: 'want' });
        toast('Añadida a Mi lista: ' + itemTitle(item));
      }
      addButton.textContent = '✓ En mi lista';
      addButton.disabled = true;
    });
  }
}

function plexLibraryCardsHTML() {
  const plex = getPlex();
  if (!plex.server) {
    return '<section class="card"><h2>En mi Plex</h2>' +
      '<p class="muted">Conecta tu Plex en Ajustes para ver aquí tu biblioteca.</p>' +
      '<button class="btn" type="button" data-nav-go="settings">Conectar Plex</button></section>';
  }
  const items = (plex.cache || []).slice().sort((a, b) => (b.lastViewedAt || 0) - (a.lastViewedAt || 0));
  if (!items.length) {
    return '<section class="card"><h2>En mi Plex</h2>' +
      '<p class="muted">Tu Plex está conectado, pero aún no hay títulos sincronizados.</p>' +
      '<button class="btn" type="button" data-nav-go="settings">Sincronizar en Ajustes</button></section>';
  }
  const cards = items.slice(0, 60).map((item, index) => {
    const tmdbId = item.guids && item.guids.tmdb;
    const meta = [item.year, typeLabel(item.type),
      item.type === 'tv' && item.leafCount ? (item.viewedLeafCount || 0) + '/' + item.leafCount + ' ep.' : '',
      item.type === 'movie' && item.viewCount > 0 ? 'Vista' : ''
    ].filter(Boolean).join(' · ');
    const inner =
      '<span class="poster-wrap">' +
        '<span class="poster-placeholder" data-plex-card-thumb="' + index + '" aria-hidden="true">▶</span>' +
        '<span class="badge">' + typeLabel(item.type) + '</span>' +
        '<span class="badge plex">PLEX</span>' +
      '</span>' +
      '<span class="poster-title">' + esc(item.title) + '</span>' +
      '<span class="poster-meta">' + esc(meta) + '</span>';
    return tmdbId
      ? '<button class="poster-card" type="button" data-open-detail data-type="' + item.type + '" data-id="' + esc(tmdbId) + '">' + inner + '</button>'
      : '<div class="poster-card">' + inner + '</div>';
  }).join('');
  return '<section class="row-section"><h2>En mi Plex</h2><div class="grid">' + cards + '</div></section>';
}

async function hydratePlexCardThumbs() {
  const plex = getPlex();
  const items = (plex.cache || []).slice().sort((a, b) => (b.lastViewedAt || 0) - (a.lastViewedAt || 0));
  const placeholders = $$('[data-plex-card-thumb]');
  for (let i = 0; i < placeholders.length; i++) {
    const item = items[Number(placeholders[i].dataset.plexCardThumb)];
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

function homeHTML(data) {
  const filter = state.homeFilter;
  let html = homeTopHTML();
  if (filter === 'plex') {
    html += continueWatchingHTML();
    html += plexLibraryCardsHTML();
    html += '<p class="footer-note">Datos e imágenes de TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>';
    return html;
  }
  const trending = data.trending.filter((item) => filter === 'all' || itemType(item) === filter);
  const hero = trending.find((item) => item.backdrop_path) || trending[0];
  if (hero) {
    const heroType = itemType(hero);
    const inLibrary = Boolean(getLibraryEntry(heroType, hero.id));
    html += '<section class="hero">' +
      (hero.backdrop_path ? '<img class="backdrop" src="' + esc(imgUrl(hero.backdrop_path, 'w1280')) + '" alt="">' : '') +
      '<div class="hero-content">' +
        '<span class="chip">' + typeLabel(heroType) + ' en tendencia</span>' +
        (findPlexMatch(heroType, hero.id, itemTitle(hero), itemYear(hero))
          ? ' <span class="chip plex-chip">EN TU PLEX</span>' : '') +
        '<h1>' + esc(itemTitle(hero)) + '</h1>' +
        '<p>' + esc(hero.overview || '') + '</p>' +
        '<div class="hero-actions">' +
          '<button class="btn" type="button" data-hero-add="' + heroType + '" data-id="' + hero.id + '"' +
            (inLibrary ? ' disabled' : '') + '>' + (inLibrary ? '✓ En mi lista' : '+ Mi lista') + '</button>' +
          '<button class="btn translucent" type="button" data-open-detail data-type="' + heroType + '" data-id="' + hero.id + '">Ver ficha</button>' +
        '</div>' +
      '</div></section>';
  }
  html += continueWatchingHTML();
  html += rowHTML('Tendencias de la semana', trending);
  if (filter === 'all' || filter === 'tv') {
    html += rowHTML('Series populares', data.tvPopular, 'tv');
    html += rowHTML('Series en emisión', data.tvOnAir, 'tv');
    html += rowHTML('Series mejor valoradas', data.tvTop, 'tv');
  }
  if (filter === 'all' || filter === 'movie') {
    html += rowHTML('Películas populares', data.moviePopular, 'movie');
    html += rowHTML('En cartelera', data.movieNow, 'movie');
    html += rowHTML('Próximos estrenos', data.movieUpcoming, 'movie');
    html += rowHTML('Películas mejor valoradas', data.movieTop, 'movie');
  }
  html += '<p class="footer-note">Datos e imágenes de TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>';
  return html;
}

async function renderHome(view) {
  if (!getTmdbToken()) {
    view.innerHTML = setupHTML();
    bindSetupForm();
    return;
  }
  if (state.homeCache) {
    view.innerHTML = homeHTML(state.homeCache);
    bindHomeTop();
    hydrateContinueWatching();
    hydratePlexCardThumbs();
    return;
  }
  view.innerHTML = homeTopHTML() + loadingHTML('Cargando tendencias, series y películas…');
  bindHomeTop();
  try {
    const results = await Promise.all([
      tmdbFetch('/trending/all/week'),
      tmdbFetch('/tv/popular'),
      tmdbFetch('/movie/popular', { region: 'ES' }),
      tmdbFetch('/tv/top_rated'),
      tmdbFetch('/movie/top_rated', { region: 'ES' }),
      tmdbFetch('/tv/on_the_air'),
      tmdbFetch('/movie/now_playing', { region: 'ES' }),
      tmdbFetch('/movie/upcoming', { region: 'ES' })
    ]);
    state.homeCache = {
      trending: (results[0].results || []).filter((item) => item.media_type === 'tv' || item.media_type === 'movie'),
      tvPopular: results[1].results || [],
      moviePopular: results[2].results || [],
      tvTop: results[3].results || [],
      movieTop: results[4].results || [],
      tvOnAir: results[5].results || [],
      movieNow: results[6].results || [],
      movieUpcoming: results[7].results || []
    };
    if (state.view === 'home') {
      view.innerHTML = homeHTML(state.homeCache);
      bindHomeTop();
      hydrateContinueWatching();
      hydratePlexCardThumbs();
    }
  } catch (err) {
    if (state.view === 'home') view.innerHTML = homeTopHTML() + errorHTML(err.message, 'retry-home');
    bindHomeTop();
  }
}

function continueWatchingHTML() {
  const plex = getPlex();
  const items = plex.continueWatching || [];
  if (!plex.server || !items.length) return '';
  const cards = items.map((item, index) => {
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

function renderSearch(view) {
  if (!getTmdbToken()) {
    view.innerHTML = setupHTML();
    bindSetupForm();
    return;
  }
  view.innerHTML =
    '<h1>Buscar</h1>' +
    '<label class="field"><span>Título de la serie o película</span>' +
    '<input id="search-input" type="search" autocomplete="off" placeholder="Ej.: Severance, Dune, La casa de papel…" value="' + esc(state.searchQuery) + '"></label>' +
    '<div class="segmented" role="group" aria-label="Tipo de búsqueda">' +
      ['all', 'tv', 'movie'].map((type) =>
        '<button type="button" data-search-type="' + type + '" class="' + (state.searchType === type ? 'active' : '') + '">' +
        (type === 'all' ? 'Todo' : type === 'tv' ? 'Series' : 'Películas') + '</button>'
      ).join('') +
    '</div>' +
    '<div id="search-results">' +
      (state.searchQuery
        ? loadingHTML('Buscando…')
        : '<div class="empty">Escribe un título para buscar en TMDB.</div>') +
    '</div>';

  const input = $('#search-input');
  let debounce = null;
  input.addEventListener('input', () => {
    state.searchQuery = input.value;
    clearTimeout(debounce);
    debounce = setTimeout(runSearch, 350);
  });
  $$('[data-search-type]').forEach((button) => {
    button.addEventListener('click', () => {
      state.searchType = button.dataset.searchType;
      $$('[data-search-type]').forEach((b) => b.classList.toggle('active', b === button));
      runSearch();
    });
  });
  if (state.searchQuery) runSearch();
  if (window.matchMedia('(min-width: 760px)').matches) input.focus();
}

async function runSearch() {
  const box = $('#search-results');
  if (!box) return;
  const query = state.searchQuery.trim();
  if (!query) {
    box.innerHTML = '<div class="empty">Escribe un título para buscar en TMDB.</div>';
    return;
  }
  box.innerHTML = loadingHTML('Buscando «' + query + '»…');
  try {
    let results;
    if (state.searchType === 'all') {
      const data = await tmdbFetch('/search/multi', { query: query, include_adult: 'false' });
      results = (data.results || []).filter((item) => item.media_type === 'tv' || item.media_type === 'movie');
    } else {
      const data = await tmdbFetch('/search/' + state.searchType, { query: query, include_adult: 'false' });
      results = (data.results || []).map((item) => Object.assign({}, item, { media_type: state.searchType }));
    }
    if (!box.isConnected || state.searchQuery.trim() !== query) return;
    if (!results.length) {
      box.innerHTML = '<div class="empty">Sin resultados para «' + esc(query) + '». Prueba con el título original o sin acentos.</div>';
      return;
    }
    box.innerHTML = '<div class="grid">' + results.map((item) => posterCardHTML(item)).join('') + '</div>';
  } catch (err) {
    if (box.isConnected) box.innerHTML = errorHTML(err.message, 'retry-search');
  }
}

function renderLibrary(view) {
  const library = getLibrary();
  const entries = Object.values(library)
    .filter((entry) => state.libraryType === 'all' || entry.type === state.libraryType)
    .filter((entry) => state.libraryStatus === 'all' || entry.status === state.libraryStatus)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  let html = '<h1>Mi lista</h1>' +
    '<p class="muted">Guardada solo en este dispositivo y navegador. Exporta una copia JSON en Ajustes para llevarla a otro sitio.</p>' +
    '<div class="segmented" role="group" aria-label="Filtrar por tipo">' +
      ['all', 'tv', 'movie'].map((type) =>
        '<button type="button" data-library-type="' + type + '" class="' + (state.libraryType === type ? 'active' : '') + '">' +
        (type === 'all' ? 'Todo' : type === 'tv' ? 'Series' : 'Películas') + '</button>'
      ).join('') +
    '</div>' +
    '<div class="segmented" role="group" aria-label="Filtrar por estado">' +
      ['all', 'want', 'watching', 'watched'].map((status) =>
        '<button type="button" data-library-status="' + status + '" class="' + (state.libraryStatus === status ? 'active' : '') + '">' +
        (status === 'all' ? 'Todos' : STATUS_LABELS[status]) + '</button>'
      ).join('') +
    '</div>';

  if (!entries.length) {
    html += '<div class="empty">Todavía no hay nada aquí con ese filtro.<br>Busca una serie o película y añádela a tu lista.</div>';
  } else {
    html += '<div class="grid">' + entries.map((entry) => {
      const watched = entry.type === 'tv' ? watchedCountForShow(entry.id) : 0;
      const poster = imgUrl(entry.poster, 'w342');
      return '<button class="poster-card" type="button" data-open-detail data-type="' + entry.type + '" data-id="' + entry.id + '">' +
        '<span class="poster-wrap">' +
          (poster ? '<img src="' + esc(poster) + '" alt="Póster de ' + esc(entry.title) + '" loading="lazy">' : '<span class="poster-placeholder" aria-hidden="true">🎬</span>') +
          '<span class="badge">' + typeLabel(entry.type) + '</span>' +
          plexBadgeHTML(entry.type, entry.id, entry.title, entry.year) +
          (entry.favorite ? '<span class="badge fav" title="Favorita">★</span>' : '') +
        '</span>' +
        '<span class="poster-title">' + esc(entry.title) + '</span>' +
        '<span class="poster-meta">' + esc([entry.year, STATUS_LABELS[entry.status] || '', entry.type === 'tv' && watched ? watched + ' ep. vistos' : ''].filter(Boolean).join(' · ')) + '</span>' +
      '</button>';
    }).join('') + '</div>';
  }
  view.innerHTML = html;

  $$('[data-library-type]').forEach((button) => {
    button.addEventListener('click', () => {
      state.libraryType = button.dataset.libraryType;
      renderLibrary(view);
    });
  });
  $$('[data-library-status]').forEach((button) => {
    button.addEventListener('click', () => {
      state.libraryStatus = button.dataset.libraryStatus;
      renderLibrary(view);
    });
  });
}

/* ---------------- Ficha de serie / película ---------------- */

async function openDetail(type, id) {
  state.view = 'detail';
  updateNav();
  const view = $('#view');
  view.innerHTML = loadingHTML('Cargando ficha…');
  window.scrollTo({ top: 0 });
  if (!getTmdbToken()) {
    const entry = getLibraryEntry(type, id);
    view.innerHTML = '<button class="btn secondary small-btn" type="button" data-nav-go="library">← Volver a Mi lista</button>' +
      '<section class="card" style="margin-top:14px"><h2>' + esc(entry ? entry.title : 'Ficha') + '</h2>' +
      '<p class="muted">Para ver la ficha completa, temporadas y episodios necesitas conectar TMDB en Ajustes.</p>' +
      '<button class="btn" type="button" data-nav-go="settings">Ir a Ajustes</button></section>';
    return;
  }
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
      loadSeason(firstSeason);
    }
    loadPlexDetailData();
  } catch (err) {
    view.innerHTML = '<button class="btn secondary small-btn" type="button" data-nav-go="home">← Volver</button>' +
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

function providersHTML(data) {
  const spain = data._providers && data._providers.results && data._providers.results.ES;
  if (!spain) {
    return '<section class="card"><h2>Dónde verla en España</h2>' +
      '<p class="muted">TMDB no tiene datos de plataformas en España para este título ahora mismo.</p></section>';
  }
  const groups = [
    ['flatrate', 'En suscripción'],
    ['free', 'Gratis con anuncios'],
    ['ads', 'Con anuncios'],
    ['rent', 'Alquiler'],
    ['buy', 'Compra']
  ];
  let html = '<section class="card"><h2>Dónde verla en España</h2>';
  let any = false;
  groups.forEach((group) => {
    const providers = spain[group[0]] || [];
    if (!providers.length) return;
    any = true;
    html += '<h3>' + group[1] + '</h3><div class="providers">' + providers.map((provider) =>
      '<span class="provider">' +
        (provider.logo_path ? '<img src="' + esc(imgUrl(provider.logo_path, 'w92')) + '" alt="" loading="lazy">' : '') +
        esc(provider.provider_name) +
      '</span>'
    ).join('') + '</div>';
  });
  if (!any) html += '<p class="muted">Sin plataformas conocidas en España ahora mismo.</p>';
  if (spain.link) {
    html += '<p><a href="' + esc(spain.link) + '" target="_blank" rel="noopener">Ver opciones y enlaces en TMDB</a></p>';
  }
  html += '<p class="small muted">Disponibilidad en streaming facilitada por JustWatch a través de TMDB. Puede cambiar sin aviso.</p></section>';
  return html;
}

function castHTML(data) {
  const cast = ((data.credits && data.credits.cast) || []).slice(0, 14);
  if (!cast.length) return '';
  return '<section class="card"><h2>Reparto</h2><div class="cast-row">' + cast.map((person) =>
    '<div class="cast-card">' +
      (person.profile_path
        ? '<img src="' + esc(imgUrl(person.profile_path, 'w185')) + '" alt="' + esc(person.name) + '" loading="lazy">'
        : '<span class="poster-placeholder" aria-hidden="true">👤</span>') +
      '<strong>' + esc(person.name) + '</strong>' +
      '<span>' + esc(person.character || '') + '</span>' +
    '</div>'
  ).join('') + '</div></section>';
}

function libraryControlsHTML(type, data) {
  const entry = getLibraryEntry(type, data.id);
  const status = entry ? entry.status : '';
  const favorite = entry && entry.favorite;
  let html = '<div class="status-actions" role="group" aria-label="Estado en Mi lista">';
  ['want', 'watching', 'watched'].forEach((value) => {
    html += '<button type="button" data-set-status="' + value + '" class="' + (status === value ? 'active' : '') + '">' +
      STATUS_LABELS[value] + '</button>';
  });
  html += '<button type="button" data-toggle-favorite class="fav ' + (favorite ? 'active' : '') + '">' +
    (favorite ? '★ Favorita' : '☆ Favorita') + '</button>';
  if (entry) {
    html += '<button type="button" data-remove-library>Quitar de Mi lista</button>';
  }
  html += '</div>';
  return html;
}

function plexPanelHTML(type, data) {
  const plex = getPlex();
  if (!plex.server) return '';
  const match = findPlexMatch(type, data.id, itemTitle(data), itemYear(data));
  if (!match) {
    return '<section class="card plex-panel"><h2>Plex</h2>' +
      '<p class="muted">No está en tu biblioteca de Plex (según la última sincronización: ' +
      esc(formatDateTime(plex.lastSync)) + ').</p></section>';
  }
  const item = match.item;
  let details = '';
  if (type === 'tv') {
    details = '<p>Tienes <strong>' + (item.leafCount || 0) + ' episodios</strong> en Plex' +
      (item.childCount ? ' en ' + item.childCount + ' temporada' + (item.childCount === 1 ? '' : 's') : '') +
      ' · <strong>' + (item.viewedLeafCount || 0) + ' vistos</strong> en Plex.</p>' +
      '<p id="plex-next-episode" class="muted">Buscando el siguiente episodio sin ver…</p>';
  } else {
    details = '<p>' + (item.viewCount > 0
      ? 'La has visto en Plex' + (item.lastViewedAt ? ' (última vez: ' + esc(formatDate(new Date(item.lastViewedAt * 1000).toISOString().slice(0, 10))) + ')' : '') + '.'
      : 'La tienes en Plex y aún no consta como vista.') + '</p>';
  }
  const openUrl = plex.server.machineId
    ? 'https://app.plex.tv/desktop/#!/server/' + encodeURIComponent(plex.server.machineId) +
      '/details?key=' + encodeURIComponent('/library/metadata/' + item.ratingKey)
    : '';
  return '<section class="card plex-panel"><h2><span class="chip plex-chip">EN TU PLEX</span></h2>' +
    details +
    (match.approximate
      ? '<p class="small muted">Coincidencia aproximada por título y año: no se escribirá nada en Plex desde esta ficha.</p>'
      : '') +
    (openUrl ? '<div class="actions"><a class="btn secondary" href="' + esc(openUrl) + '" target="_blank" rel="noopener">Abrir en Plex</a></div>' : '') +
    '</section>';
}

async function loadPlexDetailData() {
  const detail = state.detail;
  if (!detail || !detail.data || detail.type !== 'tv') return;
  const plex = getPlex();
  if (!plex.server) return;
  const match = findPlexMatch('tv', detail.id, itemTitle(detail.data), itemYear(detail.data));
  if (!match) return;
  try {
    const episodes = await fetchPlexEpisodes(match.item.ratingKey);
    if (!state.detail || state.detail.id !== detail.id) return;
    state.detail.plexEpisodes = episodes;
    const next = episodes
      .filter((episode) => episode.viewCount === 0 && episode.season !== null)
      .sort((a, b) => (a.season - b.season) || (a.episode - b.episode))[0];
    const box = $('#plex-next-episode');
    if (box) {
      box.textContent = next
        ? 'Siguiente sin ver en Plex: T' + next.season + ' E' + next.episode + (next.title ? ' · ' + next.title : '')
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
  const total = detail.data.number_of_episodes || 0;
  const watched = watchedCountForShow(detail.id);
  const percent = total > 0 ? Math.min(100, Math.round((watched / total) * 100)) : 0;
  box.innerHTML = '<p><strong>' + watched + ' de ' + total + ' episodios vistos</strong> (' + percent + '%)</p>' +
    '<div class="progress"><i style="width:' + percent + '%"></i></div>';
}

function renderDetail() {
  const detail = state.detail;
  if (!detail || !detail.data) return;
  const type = detail.type;
  const data = detail.data;
  const title = itemTitle(data);
  const trailer = (data._videos || [])[0];
  const recommendations = []
    .concat((data.recommendations && data.recommendations.results) || [])
    .concat((data.similar && data.similar.results) || [])
    .filter((item, index, list) => item.id !== data.id && list.findIndex((other) => other.id === item.id) === index);

  let html = '<button class="btn secondary small-btn" type="button" data-nav-go="home">← Volver</button>';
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
  '</div>';

  html += libraryControlsHTML(type, data);
  if (type === 'movie') {
    const entry = getLibraryEntry('movie', data.id);
    html += '<div class="actions"><button class="btn secondary" type="button" data-mark-movie-watched>' +
      (entry && entry.status === 'watched' ? '✓ Vista' : 'Marcar como vista') + '</button></div>';
  }
  if (trailer) {
    html += '<div class="actions"><a class="btn" href="https://www.youtube.com/watch?v=' + esc(trailer.key) +
      '" target="_blank" rel="noopener">▶ Ver tráiler en YouTube</a></div>';
  }
  if (data.overview) {
    html += '<section class="card"><h2>Sinopsis</h2><p>' + esc(data.overview) + '</p></section>';
  }
  html += plexPanelHTML(type, data);
  html += providersHTML(data);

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

  html += castHTML(data);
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
      renderDetail();
      if (detail.season !== null && type === 'tv') renderSeasonEpisodes();
      loadPlexDetailData();
    });
  }

  const removeButton = $('[data-remove-library]');
  if (removeButton) {
    removeButton.addEventListener('click', () => {
      removeLibraryEntry(type, data.id);
      toast('Quitada de Mi lista. El progreso de episodios se conserva.');
      renderDetail();
      if (detail.season !== null && type === 'tv') renderSeasonEpisodes();
      loadPlexDetailData();
    });
  }

  const markMovie = $('[data-mark-movie-watched]');
  if (markMovie) {
    markMovie.addEventListener('click', async () => {
      upsertLibraryEntry('movie', data, { status: 'watched' });
      await writeBackMovie(true);
      toast('Película marcada como vista.');
      renderDetail();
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
    return '<article class="episode ' + (watched ? 'watched' : '') + '">' +
      '<span class="still">' +
        (episode.still_path
          ? '<img src="' + esc(imgUrl(episode.still_path, 'w300')) + '" alt="" loading="lazy">'
          : '<span class="poster-placeholder" aria-hidden="true">▶</span>') +
      '</span>' +
      '<div class="episode-body">' +
        '<h4>' + episode.episode_number + '. ' + esc(episode.name || 'Episodio ' + episode.episode_number) + '</h4>' +
        '<span class="poster-meta">' + esc([
          episode.air_date ? formatDate(episode.air_date) : '',
          episode.runtime ? episode.runtime + ' min' : '',
          episode.vote_average ? '★ ' + Number(episode.vote_average).toFixed(1) : ''
        ].filter(Boolean).join(' · ')) + '</span>' +
        (episode.overview ? '<p>' + esc(episode.overview) + '</p>' : '') +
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
  const hasToken = Boolean(getTmdbToken());
  const plex = getPlex();
  view.innerHTML =
    '<h1>Ajustes</h1>' +

    '<section class="card"><h2>TMDB</h2>' +
      '<p class="muted">Catálogo de series y películas en español, con dónde verlas en España. ' +
      (hasToken ? 'Token guardado en este navegador.' : 'Todavía no hay token guardado.') + '</p>' +
      '<ol class="setup-steps">' +
        '<li>Crea una cuenta gratuita en <a href="https://www.themoviedb.org/signup" target="_blank" rel="noopener">themoviedb.org</a> (mejor desde el ordenador).</li>' +
        '<li>Tu cuenta → <strong>Ajustes</strong> → <strong>API</strong> → solicita acceso como desarrollador para uso personal.</li>' +
        '<li>Copia el <strong>API Read Access Token</strong> y pégalo aquí. También vale la clave API v3 de 32 caracteres.</li>' +
      '</ol>' +
      '<form id="tmdb-settings-form">' +
        '<label class="field"><span>API Read Access Token de TMDB</span>' +
        '<input id="tmdb-settings-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' +
        (hasToken ? 'Token guardado — pega uno nuevo para cambiarlo' : 'Pega tu token de TMDB') + '"></label>' +
        '<div class="actions">' +
          '<button class="btn" type="submit">Guardar token</button>' +
          (hasToken ? '<button class="btn danger" type="button" id="tmdb-remove-token">Quitar token</button>' : '') +
        '</div>' +
        '<div id="tmdb-settings-message"></div>' +
        '<p class="small muted">El token se guarda solo en este navegador y solo se envía a api.themoviedb.org. Nunca lo subas a GitHub ni lo compartas.</p>' +
      '</form>' +
    '</section>' +

    '<section class="card plex-panel"><h2>Plex</h2><div id="plex-settings">' +
      plexSettingsHTML(plex) +
    '</div></section>' +

    '<section class="card"><h2>Cuenta y sincronización</h2><div id="account-settings">' +
      accountSettingsHTML() +
    '</div></section>' +

    '<section class="card"><h2>Tus datos</h2>' +
      '<p class="muted">Mi lista, favoritas y progreso de episodios viven en este dispositivo y, si inicias sesión arriba, también se sincronizan con tu cuenta de Supabase para verlos en el iPhone y en el ordenador. Sin sesión quedan solo aquí: haz una copia JSON de vez en cuando.</p>' +
      '<div class="actions">' +
        '<button class="btn secondary" type="button" id="export-data">Exportar copia JSON</button>' +
        '<label class="btn secondary" for="import-data-file" style="cursor:pointer">Importar copia JSON</label>' +
        '<input id="import-data-file" type="file" accept="application/json,.json" hidden>' +
      '</div>' +
      '<div id="data-message"></div>' +
      '<p class="small muted">La copia incluye Mi lista y progreso. No incluye tokens de TMDB ni de Plex.</p>' +
    '</section>' +

    '<section class="card"><h2>Aplicación</h2>' +
      '<p>Versión instalada: <strong>' + APP_VERSION + '</strong></p>' +
      '<div class="actions"><button class="btn secondary" type="button" id="check-update">Buscar actualización</button></div>' +
      '<div id="update-message"></div>' +
      '<p class="small muted">Actualizar no borra tu lista ni tu progreso.</p>' +
    '</section>' +

    '<section class="card"><h2>Créditos y atribuciones</h2>' +
      '<p>Datos e imágenes de series y películas: <a href="https://www.themoviedb.org" target="_blank" rel="noopener">TMDB</a>. ' +
      'This product uses the TMDB API but is not endorsed or certified by TMDB.</p>' +
      '<p>Disponibilidad en plataformas de streaming en España: <strong>JustWatch</strong>, a través de TMDB.</p>' +
      '<p>La conexión con Plex usa la API de tu propio Plex Media Server. Plex es una marca de Plex, Inc.; esta app no está afiliada a Plex.</p>' +
    '</section>';

  bindTmdbSettings();
  bindAccountSettings();
  bindPlexSettings();
  bindDataSettings();
  const updateButton = $('#check-update');
  if (updateButton) {
    updateButton.addEventListener('click', () => checkForUpdates(true));
  }
}

function bindTmdbSettings() {
  const form = $('#tmdb-settings-form');
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = $('#tmdb-settings-token').value.trim();
    const message = $('#tmdb-settings-message');
    if (!token) {
      message.innerHTML = errorHTML('Pega primero tu token de TMDB.');
      return;
    }
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = 'Comprobando…';
    try {
      await testTmdbToken(token);
      state.homeCache = null;
      toast('Token de TMDB guardado.');
      renderSettings($('#view'));
    } catch (err) {
      message.innerHTML = errorHTML(err.message);
      button.disabled = false;
      button.textContent = 'Guardar token';
    }
  });
  const remove = $('#tmdb-remove-token');
  if (remove) {
    remove.addEventListener('click', () => {
      localStorage.removeItem(LS.tmdbToken);
      state.homeCache = null;
      toast('Token de TMDB eliminado de este navegador.');
      renderSettings($('#view'));
    });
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
          '<p class="small muted">El token de Plex equivale a una contraseña de tu cuenta: se guarda solo en este navegador, no lo compartas. Si la app está en HTTPS y tu servidor responde por HTTP en una IP local, el navegador puede bloquear la llamada; en ese caso usa «Conectar con Plex» (conexión plex.direct) o entra estando en casa o por tu VPN. No abras el puerto 32400 a internet.</p>' +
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
    '<h3>Bibliotecas a sincronizar</h3>' +
    (sections || '<p class="muted">No se encontraron bibliotecas de series o películas en este servidor.</p>') +
    '<div class="actions">' +
      '<button class="btn" type="button" id="plex-sync">Sincronizar ahora</button>' +
      '<button class="btn danger" type="button" id="plex-disconnect">Desconectar Plex</button>' +
    '</div>' +
    '<div id="plex-message"></div>' +
    plexTogglesHTML(plex) +
    '<p class="small muted">Desconectar borra los tokens y la caché de Plex de este navegador. Tu lista y tu progreso de Visto y No Visto se quedan.</p>';
}

function plexTogglesHTML(plex) {
  return '<div class="switch-row"><div><strong>Importar vistos desde Plex</strong>' +
      '<p>Al sincronizar, suma a tu progreso los episodios y películas vistos en Plex. No borra vistos que tengas solo en Visto y No Visto.</p></div>' +
      '<label class="switch"><input type="checkbox" id="plex-import-watched" ' + (plex.importWatched ? 'checked' : '') + '><i></i></label></div>' +
    '<div class="switch-row"><div><strong>Marcar también en Plex</strong>' +
      '<p>Cuando marques un episodio o película como vista en Visto y No Visto, márcalo también en tu Plex. Solo con coincidencia segura por identificador TMDB.</p></div>' +
      '<label class="switch"><input type="checkbox" id="plex-write-back" ' + (plex.writeBack ? 'checked' : '') + '><i></i></label></div>';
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
    const cache = await syncPlex((message) => plexMessage(loadingHTML(message)));
    state.homeCache = null;
    refreshPlexSettings();
    plexMessage('<div class="ok-box">Sincronización terminada: ' + cache.length +
      ' títulos de tu Plex en caché local. Busca el distintivo «En tu Plex» en las tarjetas y fichas.</div>');
    toast('Plex sincronizado: ' + cache.length + ' títulos.');
  } catch (err) {
    refreshPlexSettings();
    plexMessage(errorHTML(err.message));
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
    const pin = await plexTvFetch('/api/v2/pins?strong=true', '', 'POST');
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
        // La importación sustituye los datos: marca como borrado lo que no
        // venga en la copia para que la sincronización no lo resucite.
        const importedWatched = payload.watchedEpisodes && typeof payload.watchedEpisodes === 'object' ? payload.watchedEpisodes : {};
        Object.keys(getLibrary()).forEach((key) => {
          if (!payload.library[key]) recordLibraryTombstone(key);
        });
        Object.keys(payload.library).forEach((key) => clearLibraryTombstone(key));
        const previousWatched = getWatched();
        Object.keys(previousWatched).forEach((showKey) => {
          Object.keys(previousWatched[showKey] || {}).forEach((epKey) => {
            if (!importedWatched[showKey] || !importedWatched[showKey][epKey]) {
              recordEpisodeTombstone(showKey, epKey);
            }
          });
        });
        saveLibrary(payload.library);
        saveWatched(importedWatched);
        state.homeCache = null;
        const count = Object.keys(payload.library).length;
        if (message) {
          message.innerHTML = '<div class="ok-box">Copia importada: ' + count + ' títulos en Mi lista, con su progreso.</div>';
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
    button.classList.toggle('active', button.dataset.nav === state.view);
  });
}

function goTo(viewName) {
  state.view = viewName;
  state.detail = null;
  render();
  window.scrollTo({ top: 0 });
}

function render() {
  updateNav();
  const view = $('#view');
  if (state.view === 'home') renderHome(view);
  else if (state.view === 'search') renderSearch(view);
  else if (state.view === 'library') renderLibrary(view);
  else if (state.view === 'settings') renderSettings(view);
  else if (state.view === 'detail' && state.detail && state.detail.data) renderDetail();
  else renderHome(view);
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
  const navButton = event.target.closest('[data-nav]');
  if (navButton) {
    goTo(navButton.dataset.nav);
    return;
  }
  const navGo = event.target.closest('[data-nav-go]');
  if (navGo) {
    goTo(navGo.dataset.navGo);
    return;
  }
  const detailButton = event.target.closest('[data-open-detail]');
  if (detailButton) {
    openDetail(detailButton.dataset.type, detailButton.dataset.id);
    return;
  }
  const actionButton = event.target.closest('[data-action]');
  if (actionButton) {
    const action = actionButton.dataset.action;
    if (action === 'retry-home') {
      state.homeCache = null;
      renderHome($('#view'));
    } else if (action === 'retry-search') {
      runSearch();
    } else if (action === 'retry-detail' && state.detail) {
      openDetail(state.detail.type, state.detail.id);
    } else if (action === 'retry-season' && state.detail) {
      loadSeason(state.detail.season || 1);
    }
  }
});

document.addEventListener('DOMContentLoaded', () => {
  $('#version-label').textContent = APP_VERSION;
  const headerSettings = $('#header-settings');
  if (headerSettings) headerSettings.addEventListener('click', () => goTo('settings'));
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
  render();
  initSync();
});
