'use strict';

/* Cambiar de menú deslizando en horizontal, desde cualquier parte.
   Las dos pantallas se mueven pegadas al dedo: la que llega es una copia de
   cómo quedó ese menú la última vez, y se sustituye por la de verdad cuando
   termina el movimiento, para que construirla no provoque tirones.
   No actúa sobre filas que se desplazan en horizontal ni sobre campos de
   texto, salvo que se empiece en el borde.

   Además, el gesto «atrás» del propio sistema no saca de la app: se guardan
   unas entradas de reserva en el historial y se convierte en «menú anterior». */

const SWIPE_TABS = ['series', 'movies', 'discover', 'settings'];
const SWIPE_EDGE = 28;
const SWIPE_MS = 230;
const tabCopies = {};

// La llaman goTo y openDetail justo antes de dejar un menú.
function rememberTab() {
  const view = $('#view');
  if (!SWIPE_TABS.includes(state.view) || !view || $('.loading, .auth-screen', view)) return;
  const copy = view.cloneNode(true);
  copy.removeAttribute('id');
  copy.removeAttribute('style');
  const seen = $('.seen-section', copy); // los menús se abren siempre después de lo visto
  if (seen) seen.remove();
  $$('.grid > :nth-child(n+19), .poster-row > :nth-child(n+5), .next-list > :nth-child(n+11)', copy).forEach((node) => node.remove());
  $$('[id]', copy).forEach((node) => node.removeAttribute('id'));
  $$('img', copy).forEach((image, index) => {
    if (index < 24) image.loading = 'eager';
    else image.removeAttribute('src');
  });
  tabCopies[state.view] = copy;
}

(function () {
  let gesture = null;
  let layer = null;
  let busy = false;
  let lastChange = 0;
  const apple = /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

  function targetFor(direction) {
    if (needsAuth()) return null;
    if (state.trail.length && (state.view === 'detail' || state.view === 'person')) return direction < 0 ? 'back:' : null;
    if (state.view === 'detail') return direction < 0 ? state.lastTab || 'series' : null;
    if (state.view === 'episode') return episodeNeighbour(direction) ? 'episode:' + direction : null;
    const index = SWIPE_TABS.indexOf(state.view);
    return index < 0 ? null : SWIPE_TABS[index + direction] || null;
  }

  // Los destinos son menús, salvo en la ficha de un capítulo: el anterior o el siguiente.
  function arrive(target) {
    if (target.startsWith('episode:')) stepEpisode(Number(target.slice(8)));
    else if (target === 'back:') goBack();
    else goTo(target);
  }

  function trailCopy() {
    const last = state.trail[state.trail.length - 1];
    const copy = document.createElement('div');
    copy.className = 'view';
    copy.innerHTML = last.html;
    copy.style.marginTop = -last.scroll + 'px';
    return copy;
  }

  function episodeCopy(direction) {
    const copy = document.createElement('div');
    copy.className = 'view';
    const next = episodeNeighbour(direction);
    if (next && next.number) copy.innerHTML = episodeHTML(state.episode.id, next.season, next.number);
    return copy;
  }

  function calm() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function scrollsSideways(element) {
    for (let node = element; node && node.id !== 'view' && node !== document.body; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  }

  /* ---------- Pantalla que entra ---------- */

  function openLayer(target, direction) {
    dropLayer();
    layer = document.createElement('div');
    layer.className = 'swipe-layer';
    layer.setAttribute('aria-hidden', 'true');
    let content = target === 'back:' ? trailCopy() : target.startsWith('episode:') ? episodeCopy(direction) : tabCopies[target];
    if (!content) {
      content = document.createElement('div');
      content.className = 'view';
    }
    layer.appendChild(content);
    layer.style.transform = 'translate3d(' + direction * window.innerWidth + 'px,0,0)';
    document.body.appendChild(layer);
  }

  function dropLayer() {
    if (layer) layer.remove();
    layer = null;
  }

  function place(shift) {
    $('#view').style.transform = 'translate3d(' + shift + 'px,0,0)';
    if (layer) layer.style.transform = 'translate3d(' + (shift + gesture.direction * window.innerWidth) + 'px,0,0)';
  }

  function slide(node, from, to, ms) {
    if (!node || !node.animate) return Promise.resolve();
    node.style.transform = 'translate3d(' + to + 'px,0,0)';
    return node.animate([{ transform: 'translate3d(' + from + 'px,0,0)' }, { transform: 'translate3d(' + to + 'px,0,0)' }],
      { duration: ms, easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)' }).finished.catch(() => {});
  }

  // Espera a que las fotos visibles estén listas para que no parpadeen.
  function imagesReady(view) {
    const images = $$('img', view).filter((image) => {
      const box = image.getBoundingClientRect();
      return image.src && box.top < window.innerHeight && box.left < window.innerWidth;
    }).slice(0, 12);
    return Promise.race([
      Promise.all(images.map((image) => (image.decode ? image.decode().catch(() => {}) : null))),
      new Promise((resolve) => setTimeout(resolve, 350))
    ]);
  }

  async function finish(done) {
    const view = $('#view');
    const width = window.innerWidth;
    busy = true;
    lastChange = Date.now();
    updateNavTo(done.target);
    await Promise.all([
      slide(view, done.shift, -done.direction * width, SWIPE_MS),
      slide(layer, done.shift + done.direction * width, 0, SWIPE_MS)
    ]);
    view.style.transform = '';
    arrive(done.target);
    lastChange = Date.now();
    busy = false;
    const old = layer;
    await imagesReady(view);
    requestAnimationFrame(() => { if (old) old.remove(); if (layer === old) layer = null; });
  }

  // El botón de abajo se enciende al soltar, sin esperar a la pantalla.
  function updateNavTo(name) {
    if (!SWIPE_TABS.includes(name)) return;
    $$('.bottom-nav [data-nav]').forEach((button) => button.classList.toggle('active', button.dataset.nav === name));
  }

  async function giveBack(done) {
    const view = $('#view');
    const old = layer;
    busy = true;
    await Promise.all([
      slide(view, done.shift, 0, 180),
      old ? slide(old, done.shift + done.direction * window.innerWidth, done.direction * window.innerWidth, 180) : null
    ]);
    view.style.transform = '';
    if (old) old.remove();
    if (layer === old) layer = null;
    busy = false;
  }

  /* ---------- Gesto propio ---------- */

  document.addEventListener('touchstart', (event) => {
    if (gesture) cancel();
    if (busy || event.touches.length !== 1 || needsAuth()) return;
    /* Sin gesto en curso, la vista no debe conservar transform alguno. */
    const viewEl = $('#view');
    if (viewEl && viewEl.style.transform) viewEl.style.transform = '';
    /* Con el calendario abierto, el arrastre lateral solo cambia de mes:
       la pantalla trasera no se desplaza ni cambia de menú. */
    if (document.body.classList.contains('cal-locked')) return;
    const target = event.target;
    if (!target.closest || target.closest('.bottom-nav, .update-banner, #calendar-overlay, #search-overlay, #search-button, #calendar-button, input, select, textarea')) return;
    const touch = event.touches[0];
    const edge = touch.clientX <= SWIPE_EDGE || touch.clientX >= window.innerWidth - SWIPE_EDGE;
    if (!edge && scrollsSideways(target)) return;
    gesture = { x: touch.clientX, y: touch.clientY, direction: 0, shift: 0, trail: [] };
  }, { passive: true });

  document.addEventListener('touchmove', (event) => {
    if (!gesture) return;
    if (event.touches.length !== 1) { cancel(); return; }
    const x = event.touches[0].clientX;
    const dx = x - gesture.x;
    const dy = event.touches[0].clientY - gesture.y;
    if (!gesture.direction) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      // Claramente horizontal; si no, es el desplazamiento normal de la página.
      if (Math.abs(dx) < Math.abs(dy) * 1.3) { gesture = null; return; }
      gesture.direction = dx < 0 ? 1 : -1;
      gesture.start = dx;
      gesture.target = targetFor(gesture.direction);
      if (gesture.target && !calm()) openLayer(gesture.target, gesture.direction);
    }
    if (event.cancelable) event.preventDefault();
    gesture.trail.push({ x: x, at: event.timeStamp });
    if (gesture.trail.length > 6) gesture.trail.shift();
    const moved = Math.max(0, -(dx - gesture.start) * gesture.direction);
    // Sin menú a ese lado, la pantalla cede un poco y vuelve.
    gesture.shift = -gesture.direction * (gesture.target ? Math.min(moved, window.innerWidth) : Math.min(moved, 200) * 0.2);
    if (!calm()) place(gesture.shift);
  }, { passive: false });

  function cancel() {
    if (!gesture) return;
    const done = gesture;
    gesture = null;
    if (done.direction && !calm()) giveBack(done);
    else dropLayer();
  }

  document.addEventListener('touchend', () => {
    if (!gesture) return;
    const first = gesture.trail[0];
    const last = gesture.trail[gesture.trail.length - 1];
    const speed = first && last && last.at > first.at ? -(last.x - first.x) / (last.at - first.at) * gesture.direction : 0;
    const far = Math.abs(gesture.shift) > window.innerWidth * 0.3;
    // Basta un gesto corto y rápido, o pasar de un tercio; si se vuelve atrás, no.
    if (!gesture.direction || !gesture.target || !(speed > 0.35 && Math.abs(gesture.shift) > 20 || far && speed > -0.2)) { cancel(); return; }
    const done = gesture;
    gesture = null;
    if (calm()) { lastChange = Date.now(); arrive(done.target); return; }
    finish(done);
  });
  document.addEventListener('touchcancel', cancel);

  /* ---------- «Atrás» del sistema ---------- */

  const depthOf = (value) => (value && Number(value.reserva)) || 0;
  let depth = 0;

  // Las entradas solo cuentan para el navegador si se crean al tocar la pantalla.
  function reserve() {
    if (needsAuth()) return;
    const wanted = apple ? 6 : state.view === 'series' ? 0 : 1;
    if (depth >= wanted) return;
    depth += 1;
    window.history.pushState({ reserva: depth }, '');
  }
  document.addEventListener('touchend', () => setTimeout(reserve, 0));
  document.addEventListener('click', () => setTimeout(reserve, 0));

  window.addEventListener('popstate', (event) => {
    const before = depth;
    depth = depthOf(event.state);
    // Si el gesto propio ya ha cambiado de menú, no se cambia dos veces.
    if (busy || Date.now() - lastChange < 700 || depth === before) return;
    if (state.view === 'episode') {
      if (depth < before) { lastChange = Date.now(); leaveEpisode(); }
      return;
    }
    const target = targetFor(depth < before ? -1 : 1);
    if (!target) return;
    lastChange = Date.now();
    arrive(target); // el propio sistema ya anima este gesto
  });

  // Al recargar, el historial conserva las entradas anteriores.
  depth = depthOf(window.history.state);
})();
