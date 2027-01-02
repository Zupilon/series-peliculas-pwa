'use strict';

/* Cuenta y sincronización de Visto y No Visto.
   Habla directamente con Supabase (Auth + tabla series_user_data).
   La clave de abajo es la pública: está pensada para ir en la app. Lo que
   protege los datos son las reglas RLS de la tabla (cada usuario, lo suyo). */

const SB_URL = 'https://vibnnllkctaawmhtnotf.supabase.co';
const SB_KEY = 'sb_publishable_cXRD3Ku1sEnfqYfUDIScdQ_DK7GMKEr';
const MIN_PASSWORD = 8;

// Acceso directo con Google: así Google enseña la dirección de la app y no la
// de Supabase. «back» tiene que estar, letra por letra, entre las URI de
// redireccionamiento del cliente en Google Cloud. El ID de cliente es público.
const GOOGLE = {
  clientId: '1057292359398-c9mkl1seu6ldgqqbsb8oa5m3ps63ljbg.apps.googleusercontent.com',
  back: 'https://zupilon.github.io/series-peliculas-pwa/',
  maxMs: 15 * 60000
};

const LS_ACCOUNT = {
  session: 'sp_session',
  owner: 'sp_data_owner',     // id del usuario al que pertenecen los datos locales
  changes: 'sp_changes',      // última modificación de cada título o episodio
  verifier: 'sp_google_verifier',
  google: 'sp_google_pending'
};
const SS_AUTH_MESSAGE = 'sp_auth_message';

const account = {
  mode: 'login',              // login | signup | recover | newpassword
  message: null,              // { kind: 'ok' | 'error', text }
  syncing: null,
  timer: null,
  dirty: false,
  lastSync: null,
  syncError: ''
};

/* ---------------- Sesión ---------------- */

function getSession() {
  const session = readJSON(LS_ACCOUNT.session, null);
  return session && session.access_token && session.user && session.user.id ? session : null;
}

function saveSession(data) {
  if (!data || !data.access_token || !data.user || !data.user.id) return null;
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || '',
    expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
    user: { id: data.user.id, email: data.user.email || '' }
  };
  writeJSON(LS_ACCOUNT.session, session);
  return session;
}

async function sbRequest(path, options, token) {
  const settings = options || {};
  const headers = Object.assign({ apikey: SB_KEY }, settings.headers || {});
  if (token) headers.Authorization = 'Bearer ' + token;
  if (settings.body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetchWithTimeout(SB_URL + path, {
      method: settings.method || 'GET',
      headers: headers,
      cache: 'no-store',
      body: settings.body !== undefined ? JSON.stringify(settings.body) : undefined
    }, 15000);
  } catch (err) {
    const offline = new Error('No hay conexión con el servidor. Comprueba tu internet e inténtalo otra vez.');
    offline.network = true;
    throw offline;
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (err) { /* respuesta sin JSON */ }
  if (!response.ok) {
    const error = new Error(authErrorText(data, response.status));
    error.status = response.status;
    error.code = data && (data.error_code || data.code);
    throw error;
  }
  return data;
}

function authErrorText(data, status) {
  const code = String((data && (data.error_code || data.code)) || '');
  const texts = {
    invalid_credentials: 'Correo o contraseña incorrectos.',
    email_not_confirmed: 'Falta confirmar tu correo. Abre el enlace que te enviamos y vuelve a entrar.',
    user_already_exists: 'Ese correo ya tiene cuenta. Entra con tu contraseña.',
    email_exists: 'Ese correo ya tiene cuenta. Entra con tu contraseña.',
    weak_password: 'Esa contraseña es demasiado débil. Prueba con una más larga.',
    same_password: 'La contraseña nueva tiene que ser distinta de la anterior.',
    email_address_invalid: 'Ese correo no es válido.',
    validation_failed: 'Revisa el correo y la contraseña.',
    over_email_send_rate_limit: 'Se han enviado demasiados correos seguidos. Espera un rato e inténtalo de nuevo.',
    over_request_rate_limit: 'Demasiados intentos seguidos. Espera un momento.',
    signup_disabled: 'El registro está desactivado en el servidor.'
  };
  if (texts[code]) return texts[code];
  if (status === 429) return 'Demasiados intentos seguidos. Espera un momento.';
  return 'El servidor no ha podido completar la operación (error ' + status + ').';
}

async function refreshSession() {
  const run = async () => {
    const session = getSession();
    if (!session) return null;
    // Otra pestaña pudo renovarla mientras esperábamos.
    if (session.expires_at - Date.now() > 60000) return session;
    try {
      const data = await sbRequest('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: session.refresh_token }
      });
      return saveSession(data);
    } catch (err) {
      if (err.status === 400 || err.status === 401 || err.status === 403) {
        endSession('Tu sesión ha caducado. Vuelve a entrar; tus datos siguen guardados.', 'error');
      }
      throw err;
    }
  };
  return navigator.locks ? navigator.locks.request('sp_refresh', run) : run();
}

async function accessToken() {
  const session = getSession();
  if (!session) throw new Error('No hay sesión iniciada.');
  if (session.expires_at - Date.now() > 60000) return session.access_token;
  const renewed = await refreshSession();
  if (!renewed) throw new Error('No hay sesión iniciada.');
  return renewed.access_token;
}

function endSession(text, kind) {
  localStorage.removeItem(LS_ACCOUNT.session);
  if (text) sessionStorage.setItem(SS_AUTH_MESSAGE, JSON.stringify({ kind: kind || 'ok', text: text }));
  window.location.reload();
}

/* ---------------- Datos: qué cambió y cuándo ---------------- */

// Cada título es una clave («tv:123») y cada episodio otra («tv:123|1:4»).
function flattenData(library, watched, dismissed) {
  const flat = {};
  Object.keys(library || {}).forEach((key) => { flat[key] = library[key]; });
  Object.keys(watched || {}).forEach((show) => {
    Object.keys(watched[show] || {}).forEach((episode) => {
      flat[show + '|' + episode] = watched[show][episode];
    });
  });
  // Los descartados de Descubrir viajan con la cuenta, como una clave más.
  Object.keys(dismissed || {}).forEach((key) => { flat['descartado:' + key] = dismissed[key]; });
  return flat;
}

function unflattenData(flat) {
  const library = {};
  const watched = {};
  const dismissed = {};
  Object.keys(flat).forEach((key) => {
    if (key.indexOf('descartado:') === 0) { dismissed[key.slice(11)] = flat[key]; return; }
    const cut = key.indexOf('|');
    if (cut < 0) { library[key] = flat[key]; return; }
    const show = key.slice(0, cut);
    if (!watched[show]) watched[show] = {};
    watched[show][key.slice(cut + 1)] = flat[key];
  });
  return { library: library, watched: watched, dismissed: dismissed };
}

// Lo llaman saveLibrary y saveWatched antes de guardar.
function noteChanges(before, after) {
  const changes = readJSON(LS_ACCOUNT.changes, {});
  const now = Date.now();
  let touched = false;
  new Set(Object.keys(before).concat(Object.keys(after))).forEach((key) => {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) return;
    changes[key] = now;
    touched = true;
  });
  if (!touched) return;
  writeJSON(LS_ACCOUNT.changes, changes);
  account.dirty = true;
  scheduleSync(1500);
}

function localData() {
  return {
    library: getLibrary(),
    watched: getWatched(),
    dismissed: getDismissed(),
    changes: readJSON(LS_ACCOUNT.changes, {})
  };
}

function writeLocalData(data) {
  writeJSON(LS.library, data.library);
  writeJSON(LS.watched, data.watched);
  writeJSON(LS.dismissed, data.dismissed || {});
  writeJSON(LS_ACCOUNT.changes, data.changes);
}

function clearLocalData() {
  [LS.library, LS.watched, LS.dismissed, LS_ACCOUNT.changes, LS_ACCOUNT.owner].forEach((key) => { localStorage.removeItem(key); forgetShared(key); });
}

// Gana el cambio más reciente, también cuando ese cambio fue borrar.
function mergeData(a, b) {
  const flatA = flattenData(a.library, a.watched, a.dismissed);
  const flatB = flattenData(b.library, b.watched, b.dismissed);
  const changesA = a.changes || {};
  const changesB = b.changes || {};
  const when = (flat, changes, key) => {
    if (changes[key]) return Number(changes[key]);
    if (!(key in flat)) return 0;
    const value = flat[key];
    return Number(value && typeof value === 'object' ? value.updatedAt : value) || 1;
  };
  const flat = {};
  const changes = {};
  const keys = new Set([].concat(Object.keys(flatA), Object.keys(flatB), Object.keys(changesA), Object.keys(changesB)));
  Array.from(keys).sort().forEach((key) => {
    const timeA = when(flatA, changesA, key);
    const timeB = when(flatB, changesB, key);
    const useA = timeA === timeB ? key in flatA : timeA > timeB;
    const winner = useA ? flatA : flatB;
    if (key in winner) flat[key] = winner[key];
    changes[key] = Math.max(timeA, timeB);
  });
  return Object.assign(unflattenData(flat), { changes: changes });
}

function stableJSON(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJSON).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => JSON.stringify(key) + ':' + stableJSON(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function sameData(a, b) {
  const pick = (data) => stableJSON([flattenData(data.library, data.watched, data.dismissed), data.changes || {}]);
  return pick(a) === pick(b);
}

/* ---------------- Sincronización ---------------- */

function scheduleSync(delay) {
  if (!getSession()) return;
  clearTimeout(account.timer);
  account.timer = setTimeout(() => { syncNow().catch(() => {}); }, delay);
}

function syncNow() {
  const session = getSession();
  // Nunca subir a una cuenta los datos locales de otra persona.
  if (!session || localStorage.getItem(LS_ACCOUNT.owner) !== session.user.id) return Promise.resolve();
  if (account.syncing) return account.syncing;
  account.syncing = runSync()
    .then(() => {
      account.lastSync = Date.now();
      account.syncError = '';
    })
    .catch((err) => {
      account.syncError = err.message;
      throw err;
    })
    .finally(() => {
      account.syncing = null;
      paintSyncStatus();
      if (account.dirty && !account.syncError) scheduleSync(500);
    });
  paintSyncStatus();
  return account.syncing;
}

async function runSync() {
  const userId = getSession().user.id;
  const table = '/rest/v1/series_user_data';
  const mine = '?user_id=eq.' + encodeURIComponent(userId);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const token = await accessToken();
    const rows = await sbRequest(table + mine + '&select=data,updated_at', {}, token);
    const row = rows && rows[0];
    const cloud = Object.assign({ library: {}, watched: {}, dismissed: {}, changes: {} }, row ? row.data : {});
    account.dirty = false;
    const merged = mergeData(localData(), cloud);

    if (!row || !sameData(merged, cloud)) {
      const payload = { data: merged, updated_at: new Date().toISOString() };
      try {
        // Solo escribe si nadie más lo ha cambiado desde que lo leímos.
        const saved = row
          ? await sbRequest(table + mine + '&updated_at=eq.' + encodeURIComponent(row.updated_at), {
              method: 'PATCH', body: payload, headers: { Prefer: 'return=representation' }
            }, token)
          : await sbRequest(table, {
              method: 'POST', body: Object.assign({ user_id: userId }, payload), headers: { Prefer: 'return=representation' }
            }, token);
        if (!saved || !saved.length) { account.dirty = true; continue; }
      } catch (err) {
        account.dirty = true;
        if (err.status === 409) continue;
        throw err;
      }
    }

    // El usuario pudo cerrar sesión o marcar algo mientras se guardaba.
    const session = getSession();
    if (!session || session.user.id !== userId) return;
    const current = localData();
    const final = mergeData(current, merged);
    if (!sameData(final, current)) {
      writeLocalData(final);
      refreshAfterSync();
    }
    return;
  }
  throw new Error('Hay otro dispositivo guardando a la vez. Se reintentará.');
}

function refreshAfterSync() {
  if (state.view === 'series' || state.view === 'movies' || state.view === 'discover') render();
}

function paintSyncStatus() {
  const el = $('#sync-status');
  if (el) el.textContent = syncStatusText();
}

function syncStatusText() {
  if (account.syncing) return 'Sincronizando…';
  if (account.syncError) return 'Sin sincronizar: ' + account.syncError;
  if (account.lastSync) return 'Sincronizado: ' + formatDateTime(account.lastSync);
  return 'Pendiente de sincronizar.';
}

/* ---------------- Entrar, registrarse y salir ---------------- */

function appUrl() {
  return window.location.origin + window.location.pathname;
}

async function afterLogin(session) {
  const owner = localStorage.getItem(LS_ACCOUNT.owner);
  if (owner && owner !== session.user.id) {
    // Los datos de este navegador son de otra persona: no se mezclan.
    clearLocalData();
    disconnectPlex();
  }
  localStorage.setItem(LS_ACCOUNT.owner, session.user.id);
  account.message = null;
  state.view = 'series';
  render();
  try {
    await syncNow();
  } catch (err) {
    toast('Has entrado, pero no se pudo sincronizar todavía.');
  }
  startPlexLink().catch(() => {});
}

function randomVerifier() {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  return base64Url(bytes);
}

function base64Url(bytes) {
  return btoa(String.fromCharCode.apply(null, bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function loginWithGoogleDirect() {
  // Google recibe el número al azar cifrado y Supabase comprueba el original.
  const nonce = randomVerifier();
  const stateKey = randomVerifier();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce));
  writeJSON(LS_ACCOUNT.google, { nonce: nonce, state: stateKey, at: Date.now() });
  window.location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: GOOGLE.clientId,
    redirect_uri: GOOGLE.back,
    response_type: 'id_token',
    scope: 'openid email profile',
    nonce: toHex(new Uint8Array(digest)),
    state: stateKey,
    prompt: 'select_account'
  });
}

async function finishGoogleDirect(idToken, returnedState) {
  const pending = readJSON(LS_ACCOUNT.google, null);
  localStorage.removeItem(LS_ACCOUNT.google);
  if (!pending || !pending.nonce || pending.state !== returnedState || Date.now() - pending.at > GOOGLE.maxMs) {
    throw new Error('El acceso con Google no se completó. Inténtalo otra vez.');
  }
  return saveSession(await sbRequest('/auth/v1/token?grant_type=id_token', {
    method: 'POST', body: { provider: 'google', id_token: idToken, nonce: pending.nonce }
  }));
}

async function loginWithGoogle() {
  if (appUrl().replace(/index\.html$/, '') === GOOGLE.back) {
    await loginWithGoogleDirect();
    return;
  }
  // En cualquier otra dirección (pruebas, copias) se pasa por Supabase.
  const settings = await sbRequest('/auth/v1/settings');
  if (!settings || !settings.external || !settings.external.google) {
    throw new Error('El acceso con Google todavía no está activado. De momento, entra con tu correo.');
  }
  const verifier = randomVerifier();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  localStorage.setItem(LS_ACCOUNT.verifier, verifier);
  window.location.href = SB_URL + '/auth/v1/authorize?' + new URLSearchParams({
    provider: 'google',
    redirect_to: appUrl(),
    code_challenge: base64Url(new Uint8Array(digest)),
    code_challenge_method: 's256'
  });
}

// Vuelta de Google o de los enlaces del correo.
async function handleAuthReturn() {
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const failed = query.get('error') || hash.get('error');
  const code = query.get('code');
  const token = hash.get('access_token');
  const idToken = hash.get('id_token');
  if (!failed && !code && !token && !idToken) return;
  window.history.replaceState(null, '', window.location.pathname);

  if (failed) {
    localStorage.removeItem(LS_ACCOUNT.google);
    if (failed === 'access_denied' && !query.get('error_code') && !hash.get('error_code')) {
      account.message = { kind: 'error', text: 'Has cancelado el acceso con Google.' };
      return;
    }
    const expired = (query.get('error_code') || hash.get('error_code')) === 'otp_expired';
    account.message = { kind: 'error', text: expired
      ? 'Ese enlace ha caducado o ya se usó. Si ya confirmaste el correo, entra con tu contraseña.'
      : 'No se pudo completar el acceso. Inténtalo otra vez.' };
    return;
  }

  try {
    if (idToken) {
      const session = await finishGoogleDirect(idToken, hash.get('state'));
      if (!session) throw new Error('El acceso con Google no se completó. Inténtalo otra vez.');
      await afterLogin(session);
      return;
    }
    if (code) {
      const verifier = localStorage.getItem(LS_ACCOUNT.verifier);
      localStorage.removeItem(LS_ACCOUNT.verifier);
      if (!verifier) throw new Error('El acceso con Google no se completó. Inténtalo otra vez.');
      const data = await sbRequest('/auth/v1/token?grant_type=pkce', {
        method: 'POST', body: { auth_code: code, code_verifier: verifier }
      });
      const session = saveSession(data);
      if (!session) throw new Error('El acceso con Google no se completó. Inténtalo otra vez.');
      await afterLogin(session);
      return;
    }
    const recovery = hash.get('type') === 'recovery';
    // Un enlace no debe cambiar la cuenta de quien ya tiene sesión abierta.
    if (getSession() && !recovery) return;
    const user = await sbRequest('/auth/v1/user', {}, token);
    const session = saveSession({
      access_token: token,
      refresh_token: hash.get('refresh_token'),
      expires_in: hash.get('expires_in'),
      user: user
    });
    if (recovery) {
      account.mode = 'newpassword';
      return;
    }
    if (session) await afterLogin(session);
  } catch (err) {
    account.message = { kind: 'error', text: err.message };
  }
}

async function logout() {
  const button = $('#logout');
  if (button) { button.disabled = true; button.textContent = 'Cerrando sesión…'; }
  let synced = false;
  try {
    await syncNow();
    if (account.dirty) await syncNow();
    synced = !account.dirty;
  } catch (err) { /* se pregunta abajo */ }
  if (!synced && !window.confirm('No se han podido sincronizar los últimos cambios. Se quedarán guardados en este navegador hasta que vuelvas a entrar con esta cuenta. ¿Cerrar sesión?')) {
    if (button) { button.disabled = false; button.textContent = 'Cerrar sesión'; }
    return;
  }
  clearTimeout(account.timer);
  const session = getSession();
  if (session) {
    try { await sbRequest('/auth/v1/logout?scope=local', { method: 'POST', body: {} }, session.access_token); } catch (err) { /* caduca sola */ }
  }
  try { await uploadPlexLink(); } catch (err) { /* se queda en este aparato */ }
  // Si Plex ya está a salvo en la cuenta, no se deja su clave en este aparato.
  if (session && getPlex().server && localStorage.getItem(LS_PLEX_LINK.saved) === plexLinkPrint(session.user.id, plexLinkFrom(getPlex()))) disconnectPlex();
  if (synced && session) {
    clearLocalData();
    localStorage.setItem(LS_ACCOUNT.owner, session.user.id);
  }
  endSession('Has cerrado la sesión.', 'ok');
}

async function deleteAccount() {
  const input = $('#delete-confirm');
  const button = $('#delete-account');
  const message = $('#delete-message');
  if (input.value.trim().toUpperCase() !== 'ELIMINAR') {
    message.innerHTML = errorHTML('Escribe ELIMINAR para confirmarlo.');
    return;
  }
  button.disabled = true;
  button.textContent = 'Eliminando…';
  clearTimeout(account.timer);
  try {
    if (account.syncing) await account.syncing.catch(() => {});
    await sbRequest('/rest/v1/rpc/delete_my_account', { method: 'POST', body: {} }, await accessToken());
  } catch (err) {
    message.innerHTML = errorHTML('No se ha eliminado la cuenta. ' + err.message);
    button.disabled = false;
    button.textContent = 'Eliminar definitivamente';
    return;
  }
  clearTimeout(account.timer);
  account.dirty = false;
  clearLocalData();
  disconnectPlex();
  endSession('Tu cuenta y todos sus datos se han eliminado.', 'ok');
}

/* ---------------- Pantalla de acceso ---------------- */

function needsAuth() {
  return !getSession() || account.mode === 'newpassword';
}

function authMessageHTML() {
  if (!account.message) return '';
  return '<div class="' + (account.message.kind === 'ok' ? 'ok-box' : 'error-box') + '">' + esc(account.message.text) + '</div>';
}

function passwordFieldHTML(label, autocomplete) {
  return '<label class="field" for="auth-password"><span>' + label + '</span></label>' +
    '<div class="password-box">' +
      '<input id="auth-password" type="password" autocomplete="' + autocomplete + '" required' +
      (autocomplete === 'new-password' ? ' minlength="' + MIN_PASSWORD + '"' : '') + '>' +
      '<button type="button" id="auth-toggle" aria-pressed="false">Mostrar</button>' +
    '</div>' +
    (autocomplete === 'new-password' ? '<p class="small muted">Mínimo ' + MIN_PASSWORD + ' caracteres.</p>' : '');
}

function emailFieldHTML(email) {
  return '<label class="field"><span>Correo</span>' +
    '<input id="auth-email" type="email" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false" required value="' + esc(email) + '"></label>';
}

function renderAuth(view) {
  const mode = account.mode;
  const previous = $('#auth-email');
  const email = previous ? previous.value : '';
  let body = '';

  if (mode === 'newpassword') {
    body = '<h1>Elige una contraseña nueva</h1>' + authMessageHTML() +
      '<form id="auth-form">' + passwordFieldHTML('Contraseña nueva', 'new-password') +
      '<button class="btn" type="submit">Guardar contraseña</button></form>';
  } else if (mode === 'recover') {
    body = '<h1>Recuperar contraseña</h1>' +
      '<p class="muted">Te enviaremos un enlace para elegir una nueva.</p>' + authMessageHTML() +
      '<form id="auth-form">' + emailFieldHTML(email) +
      '<button class="btn" type="submit">Enviar enlace</button></form>' +
      '<button class="link-button" type="button" data-auth-mode="login">Volver a entrar</button>';
  } else {
    const signup = mode === 'signup';
    body = '<h1>' + (signup ? 'Crea tu cuenta' : 'Entra en tu cuenta') + '</h1>' +
      '<div class="segmented" role="group" aria-label="Entrar o crear cuenta">' +
        '<button type="button" data-auth-mode="login" aria-pressed="' + !signup + '" class="' + (signup ? '' : 'active') + '">Entrar</button>' +
        '<button type="button" data-auth-mode="signup" aria-pressed="' + signup + '" class="' + (signup ? 'active' : '') + '">Crear cuenta</button>' +
      '</div>' + authMessageHTML() +
      '<button class="btn google-button" type="button" id="auth-google">Continuar con Google</button>' +
      '<p class="auth-divider"><span>o con tu correo</span></p>' +
      '<form id="auth-form">' + emailFieldHTML(email) +
        passwordFieldHTML('Contraseña', signup ? 'new-password' : 'current-password') +
        '<button class="btn" type="submit">' + (signup ? 'Crear cuenta' : 'Entrar') + '</button>' +
      '</form>' +
      (signup ? '' : '<button class="link-button" type="button" data-auth-mode="recover">He olvidado mi contraseña</button>');
  }

  view.innerHTML = '<div class="auth-screen">' +
    '<div class="auth-brand"><img src="icons/icon.svg?v=34" alt="" width="84" height="84">' +
      '<p class="auth-name">Visto y <em>No Visto</em></p>' +
      '<p class="muted">Tus series y películas: lo que has visto y lo que te queda.</p></div>' +
    '<section class="card auth-card">' + body + '</section>' +
    '<p class="small muted auth-version"><a href="privacidad.html">Política de privacidad</a> · <span>' + APP_VERSION + '</span></p></div>';
  bindAuth(view);
}

function setAuthMessage(kind, text) {
  account.message = { kind: kind, text: text };
  renderAuth($('#view'));
}

function bindAuth(view) {
  $$('[data-auth-mode]', view).forEach((button) => {
    button.addEventListener('click', () => {
      account.mode = button.dataset.authMode;
      account.message = null;
      renderAuth(view);
    });
  });

  const toggle = $('#auth-toggle', view);
  if (toggle) {
    toggle.addEventListener('click', () => {
      const input = $('#auth-password', view);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.textContent = show ? 'Ocultar' : 'Mostrar';
      toggle.setAttribute('aria-pressed', String(show));
    });
  }

  const google = $('#auth-google', view);
  if (google) {
    google.addEventListener('click', async () => {
      google.disabled = true;
      google.textContent = 'Abriendo Google…';
      try {
        await loginWithGoogle();
      } catch (err) {
        setAuthMessage('error', err.message);
      }
    });
  }

  $('#auth-form', view).addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Un momento…';
    try {
      await submitAuth();
    } catch (err) {
      const password = $('#auth-password', view);
      const typed = password ? password.value : '';
      setAuthMessage('error', err.message);
      const again = $('#auth-password', view);
      if (again) again.value = typed;
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.textContent = label;
      }
    }
  });
}

async function submitAuth() {
  const emailInput = $('#auth-email');
  const passwordInput = $('#auth-password');
  const email = emailInput ? emailInput.value.trim() : '';
  const password = passwordInput ? passwordInput.value : '';
  const back = '?redirect_to=' + encodeURIComponent(appUrl());

  if (account.mode === 'recover') {
    await sbRequest('/auth/v1/recover' + back, { method: 'POST', body: { email: email } });
    setAuthMessage('ok', 'Si ese correo tiene cuenta, recibirás un enlace para cambiar la contraseña.');
    return;
  }

  if (account.mode === 'newpassword') {
    await sbRequest('/auth/v1/user', { method: 'PUT', body: { password: password } }, await accessToken());
    account.mode = 'login';
    toast('Contraseña cambiada.');
    await afterLogin(getSession());
    return;
  }

  if (account.mode === 'signup') {
    const data = await sbRequest('/auth/v1/signup' + back, { method: 'POST', body: { email: email, password: password } });
    const session = saveSession(data);
    if (session) { await afterLogin(session); return; }
    const user = (data && data.user) || data || {};
    account.mode = 'login';
    if (Array.isArray(user.identities) && !user.identities.length) {
      setAuthMessage('error', 'Ese correo ya tiene cuenta. Entra con tu contraseña.');
    } else {
      setAuthMessage('ok', 'Cuenta creada. Te hemos enviado un correo: pulsa el enlace para confirmarla y después entra aquí.');
    }
    return;
  }

  const data = await sbRequest('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: email, password: password } });
  const session = saveSession(data);
  if (!session) throw new Error('No se pudo iniciar sesión. Inténtalo otra vez.');
  await afterLogin(session);
}

/* ---------------- Cuenta en Ajustes ---------------- */

function accountSettingsHTML() {
  const session = getSession();
  return '<section class="card"><h2>Tu cuenta</h2>' +
    '<p class="account-email">' + esc(session ? session.user.email : '') + '</p>' +
    '<p class="small muted" id="sync-status" role="status">' + esc(syncStatusText()) + '</p>' +
    '<div class="actions">' +
      '<button class="btn secondary" type="button" id="sync-now">Sincronizar ahora</button>' +
      '<button class="btn secondary" type="button" id="logout">Cerrar sesión</button>' +
    '</div>' +
    '<details class="delete-account" id="eliminar-cuenta"><summary>Eliminar cuenta</summary>' +
      '<p>Se borrarán <strong>para siempre</strong> tu cuenta, tu lista, tus favoritas y tu progreso, también en tus otros dispositivos. Tu Plex no se toca. Si quieres conservar la lista, exporta antes una copia en «Tus datos».</p>' +
      '<form id="delete-form"><label class="field"><span>Escribe ELIMINAR para confirmarlo</span>' +
      '<input id="delete-confirm" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>' +
      '<button class="btn danger" type="submit" id="delete-account">Eliminar definitivamente</button>' +
      '<div id="delete-message" role="alert"></div></form>' +
    '</details></section>';
}

function bindAccountSettings() {
  $('#sync-now').addEventListener('click', () => { syncNow().catch(() => {}); });
  $('#logout').addEventListener('click', logout);
  $('#delete-form').addEventListener('submit', (event) => {
    event.preventDefault();
    deleteAccount();
  });
}

async function startAccount() {
  const saved = sessionStorage.getItem(SS_AUTH_MESSAGE);
  if (saved) {
    sessionStorage.removeItem(SS_AUTH_MESSAGE);
    try { account.message = JSON.parse(saved); } catch (err) { /* nada que mostrar */ }
  }
  const hadSession = Boolean(getSession());
  const returning = /[?&#](code|error|access_token|id_token)=/.test(window.location.search + window.location.hash);
  if (returning) {
    $('#view').innerHTML = loadingHTML('Entrando…');
    document.body.classList.toggle('auth-mode', !hadSession);
    await handleAuthReturn();
  }
  render();
  if (hadSession && !needsAuth()) {
    scheduleSync(0);
    if (!returning) startPlexLink().catch(() => {});
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleSync(300);
    else if (account.dirty) syncNow().catch(() => {});
  });
  window.addEventListener('online', () => scheduleSync(300));
  // Si se entra o se sale en otra pestaña, esta se pone al día.
  window.addEventListener('storage', (event) => {
    if (event.key === LS_ACCOUNT.session && Boolean(event.oldValue) !== Boolean(event.newValue)) window.location.reload();
  });
}
