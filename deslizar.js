'use strict';

/* Cambiar de menú deslizando desde el borde de la pantalla.
   Borde derecho hacia dentro: menú siguiente. Borde izquierdo hacia dentro:
   menú anterior, o salir de la ficha. Lejos de los bordes no actúa, para no
   estorbar a las filas que se desplazan en horizontal. */

const SWIPE_TABS = ['home', 'library', 'settings', 'search'];
const SWIPE_EDGE = 44;      // ancho de la zona del borde
const SWIPE_COMMIT = 70;    // recorrido mínimo para cambiar

(function () {
  let gesture = null;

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

  document.addEventListener('touchstart', (event) => {
    gesture = null;
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    const direction = touch.clientX <= SWIPE_EDGE ? -1 : touch.clientX >= window.innerWidth - SWIPE_EDGE ? 1 : 0;
    if (!direction || event.target.closest('.bottom-nav, .update-banner')) return;
    const target = targetFor(direction);
    if (target) gesture = { x: touch.clientX, y: touch.clientY, direction: direction, target: target, locked: false, moved: 0 };
  }, { passive: true });

  document.addEventListener('touchmove', (event) => {
    if (!gesture) return;
    if (event.touches.length !== 1) { cancel(); return; }
    const dx = event.touches[0].clientX - gesture.x;
    const dy = event.touches[0].clientY - gesture.y;
    if (!gesture.locked) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      // En vertical, o hacia fuera de la pantalla, no es este gesto.
      if (Math.abs(dy) >= Math.abs(dx) || dx * gesture.direction > 0) { gesture = null; return; }
      gesture.locked = true;
    }
    if (event.cancelable) event.preventDefault();
    gesture.moved = Math.max(0, -dx * gesture.direction);
    if (!calm()) $('#view').style.transform = 'translateX(' + (-gesture.direction * Math.min(gesture.moved, 160) * 0.5) + 'px)';
  }, { passive: false });

  function cancel() {
    if (!gesture) return;
    const view = $('#view');
    const from = gesture.locked ? -gesture.direction * Math.min(gesture.moved, 160) * 0.5 : 0;
    view.style.transform = '';
    if (from) settle(view, from);
    gesture = null;
  }

  document.addEventListener('touchend', () => {
    if (!gesture) return;
    if (!gesture.locked || gesture.moved < SWIPE_COMMIT) { cancel(); return; }
    const done = gesture;
    gesture = null;
    const view = $('#view');
    view.style.transform = '';
    goTo(done.target);
    settle(view, done.direction * 90);
  });
  document.addEventListener('touchcancel', cancel);
})();
