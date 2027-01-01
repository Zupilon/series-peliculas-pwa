'use strict';

/* Recordar Plex en la cuenta: se conecta una vez y, al entrar en otro
   dispositivo o tras reinstalar la app, el enlace vuelve solo.
   En el servidor va cifrado (Supabase Vault) y solo su dueño puede leerlo. */

const LS_PLEX_LINK = {
  saved: 'sp_plex_link_saved',    // huella de lo último guardado, para no repetir
  forget: 'sp_plex_link_forget'   // quedó pendiente borrarlo de la cuenta
};
let plexLinkTimer = null;

function plexLinkUser() {
  const session = getSession();
  // Con los datos locales de otra persona no se guarda ni se recupera nada.
  return session && localStorage.getItem('sp_data_owner') === session.user.id ? session.user.id : '';
}

function plexRemembered(plex) {
  return plex.remember !== false;
}

function plexLinkFrom(plex) {
  return {
    clientId: plex.clientId,
    accountToken: plex.accountToken,
    server: plex.server,
    sections: plex.sections,
    importWatched: plex.importWatched,
    writeBack: plex.writeBack,
    hidden: plex.hidden
  };
}

// La dirección del servidor cambia según estés en casa o fuera: no cuenta.
function plexLinkPrint(user, link) {
  const text = stableJSON([user, Object.assign({}, link, { server: Object.assign({}, link.server, { uri: '' }) })]);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return text.length + ':' + hash.toString(36);
}

async function plexLinkCall(name, body) {
  return sbRequest('/rest/v1/rpc/' + name, { method: 'POST', body: body || {} }, await accessToken());
}

// La llama savePlex cada vez que cambia algo.
function schedulePlexLinkSave() {
  clearTimeout(plexLinkTimer);
  plexLinkTimer = setTimeout(() => { uploadPlexLink().catch(() => {}); }, 1500);
}

async function uploadPlexLink() {
  const user = plexLinkUser();
  const plex = getPlex();
  if (!user || !plex.server || !plexRemembered(plex)) return;
  const link = plexLinkFrom(plex);
  const print = plexLinkPrint(user, link);
  if (localStorage.getItem(LS_PLEX_LINK.saved) === print) return;
  await plexLinkCall('save_plex_link', { link: link });
  localStorage.setItem(LS_PLEX_LINK.saved, print);
  localStorage.removeItem(LS_PLEX_LINK.forget);
}

// Al desconectar Plex o al apagar «Recordar en mi cuenta».
async function forgetPlexLink() {
  const user = plexLinkUser();
  if (!user) return;
  clearTimeout(plexLinkTimer);
  localStorage.setItem(LS_PLEX_LINK.forget, user);
  localStorage.removeItem(LS_PLEX_LINK.saved);
  await plexLinkCall('delete_plex_link');
  localStorage.removeItem(LS_PLEX_LINK.forget);
}

// Al abrir la app con sesión y al entrar.
async function startPlexLink() {
  const user = plexLinkUser();
  if (!user) return;
  // Si se desconectó sin conexión, primero se termina de borrar.
  if (localStorage.getItem(LS_PLEX_LINK.forget) === user && !(getPlex().server && plexRemembered(getPlex()))) {
    await forgetPlexLink();
    return;
  }
  if (getPlex().server) { await uploadPlexLink(); return; }
  const link = await plexLinkCall('get_plex_link');
  if (!link || !link.server || !link.server.uri || !link.server.accessToken) return;
  if (getPlex().server || plexLinkUser() !== user) return; // se conectó a mano mientras tanto
  const plex = Object.assign(getPlex(), {
    clientId: link.clientId || getPlex().clientId,
    accountToken: link.accountToken || '',
    server: link.server,
    sections: Array.isArray(link.sections) ? link.sections : [],
    importWatched: link.importWatched !== false,
    writeBack: Boolean(link.writeBack),
    hidden: link.hidden || {},
    remember: true,
    lastSync: 0,
    lastAutoSyncAttempt: Date.now()
  });
  localStorage.setItem(LS_PLEX_LINK.saved, plexLinkPrint(user, plexLinkFrom(plex)));
  savePlex(plex);
  toast('Plex conectado desde tu cuenta. Sincronizando…');
  if (state.view === 'settings') refreshPlexSettings();
  try {
    await syncPlexOnce();
  } catch (err) { /* el servidor puede estar apagado: se reintenta solo */ }
  state.homeCache = null;
  if (state.view === 'settings') refreshPlexSettings();
  else if (state.view === 'series' || state.view === 'movies') render();
}

function plexRememberHTML(plex) {
  return '<div class="switch-row"><div><strong>Recordar Plex en mi cuenta</strong>' +
    '<p>Se guarda cifrado en el servidor de la app. Al reinstalarla o entrar en otro dispositivo, Plex se conecta solo.</p></div>' +
    '<label class="switch"><input type="checkbox" id="plex-remember" aria-label="Recordar Plex en mi cuenta" ' + (plexRemembered(plex) ? 'checked' : '') + '><i></i></label></div>';
}

function bindPlexRemember() {
  const toggle = $('#plex-remember');
  if (!toggle) return;
  toggle.addEventListener('change', async () => {
    const plex = getPlex();
    plex.remember = toggle.checked;
    savePlex(plex);
    try {
      if (toggle.checked) {
        await uploadPlexLink();
        toast('Plex se recordará en tu cuenta.');
      } else {
        await forgetPlexLink();
        toast('Plex solo se guardará en este dispositivo.');
      }
    } catch (err) {
      toast('Sin conexión: se aplicará en cuanto vuelva.');
    }
  });
}
