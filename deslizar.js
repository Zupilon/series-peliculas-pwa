'use strict';

/* Cambiar de menú deslizando en horizontal, desde cualquier parte.
   Hacia la izquierda, menú siguiente; hacia la derecha, el anterior o salir de
   la ficha. No actúa sobre filas que se desplazan en horizontal ni sobre
   campos de texto, salvo que se empiece en el borde.

   Además, el gesto «atrás» del propio sistema no saca de la app: se guardan
   unas entradas de reserva en el historial y se convierte en «menú anterior». */

const SWIPE_TABS = ['home', 'library', 'settings', 'search'];
const SWIPE_EDGE = 28;
const SWIPE_COMMIT = 60;

(function () {
  let gesture = null;
  let lastChange = 0;
  const apple = /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

  function targetFor(direction) {
    if (needsAuth()) return null;
    if (state.view === 'detail') return direction < 0 ? state.lastTab || 'home' : null;
    const index = SWIPE_TABS.indexOf(state.view);
    return index < 0 ? null : SWIPE_TABS[index + direction] || null;
  }

  function calm() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function settle(view, from) {
    if (calm() || !view.animate) return;
    view.animate([{ transform: 'translateX(' + from + 'px)', opacity: 0.4 }, { transform: 'none', opacity: 1 }],
      { duration: 190, easing: 'ease-out' });
  }

  function change(direction) {
    const target = targetFor(direction);
    if (!target) return;
    lastChange = Date.now();
    goTo(target);
    settle($('#view'), direction * 90);
  }

  function scrollsSideways(element) {
    for (let node = element; node && node.id !== 'view' && node !== document.body; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  }

  /* ---------- Gesto propio ---------- */

  document.addEventListener('touchstart', (event) => {
    gesture = null;
    if (event.touches.length !== 1 || needsAuth()) return;
    const target = event.target;
    if (!target.closest || target.closest('.bottom-nav, .update-banner, input, select, textarea')) return;
    const touch = event.touches[0];
    const edge = touch.clientX <= SWIPE_EDGE || touch.clientX >= window.innerWidth - SWIPE_EDGE;
    if (!edge && scrollsSideways(target)) return;
    gesture = { x: touch.clientX, y: touch.clientY, at: Date.now(), direction: 0, moved: 0 };
  }, { passive: true });

  document.addEventListener('touchmove', (event) => {
    if (!gesture) return;
    if (event.touches.length !== 1) { cancel(); return; }
    const dx = event.touches[0].clientX - gesture.x;
    const dy = event.touches[0].clientY - gesture.y;
    if (!gesture.direction) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // Claramente horizontal; si no, es el desplazamiento normal de la página.
      if (Math.abs(dx) < Math.abs(dy) * 1.4) { gesture = null; return; }
      gesture.direction = dx < 0 ? 1 : -1;
      gesture.target = targetFor(gesture.direction);
    }
    if (event.cancelable) event.preventDefault();
    gesture.moved = Math.max(0, -dx * gesture.direction);
    // Sin menú a ese lado, la pantalla cede un poco y vuelve.
    gesture.shift = -gesture.direction * Math.min(gesture.moved, 160) * (gesture.target ? 0.5 : 0.12);
    if (!calm()) $('#view').style.transform = 'translateX(' + gesture.shift + 'px)';
  }, { passive: false });

  function cancel() {
    if (!gesture) return;
    const view = $('#view');
    view.style.transform = '';
    if (gesture.shift && view.animate && !calm()) {
      view.animate([{ transform: 'translateX(' + gesture.shift + 'px)' }, { transform: 'none' }], { duration: 150, easing: 'ease-out' });
    }
    gesture = null;
  }

  document.addEventListener('touchend', () => {
    if (!gesture) return;
    const quick = gesture.moved > 30 && gesture.moved / Math.max(1, Date.now() - gesture.at) > 0.5;
    if (!gesture.direction || !gesture.target || (gesture.moved < SWIPE_COMMIT && !quick)) { cancel(); return; }
    const direction = gesture.direction;
    gesture = null;
    $('#view').style.transform = '';
    change(direction);
  });
  document.addEventListener('touchcancel', cancel);

  /* ---------- «Atrás» del sistema ---------- */

  const depthOf = (value) => (value && Number(value.reserva)) || 0;
  let depth = 0;

  // Las entradas solo cuentan para el navegador si se crean al tocar la pantalla.
  function reserve() {
    if (needsAuth()) return;
    const wanted = apple ? 6 : state.view === 'home' ? 0 : 1;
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
    if (Date.now() - lastChange < 700 || depth === before) return;
    change(depth < before ? -1 : 1);
  });

  // Al recargar, el historial conserva las entradas anteriores.
  depth = depthOf(window.history.state);
})();
