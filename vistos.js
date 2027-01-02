'use strict';

/* Lo ya visto, atenuado y justo encima de lo que toca ver. Series y Películas
   se abren siempre en lo pendiente; hacia arriba está lo anterior, con lo más
   reciente abajo del todo. */

const SEEN_PAGE = 20;
const seenList = { limit: SEEN_PAGE, back: null, details: {}, queue: [], working: 0, observer: null };

if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';

function seenItems(type) {
  const library = Object.values(getLibrary()).filter((entry) => entry && entry.type === type && entry.id);
  if (type === 'movie') {
    return library.filter((entry) => entry.status === 'watched').map((entry) => {
      const time = movieSeenTime(entry);
      return { entry: entry, time: time, order: time || Number(entry.updatedAt) || 0 };
    }).sort((a, b) => a.order - b.order || String(a.entry.title).localeCompare(String(b.entry.title)));
  }
  const watched = readShared(LS.watched, {});
  const items = [];
  library.forEach((entry) => {
    const episodes = watched[libraryKey('tv', entry.id)];
    if (!episodes) return;
    const plexDates = plexSeenDates(entry.id, entry.title, entry.year);
    Object.keys(episodes).forEach((key) => {
      const parts = key.split(':').map(Number);
      items.push({ entry: entry, season: parts[0], episode: parts[1], order: plexDates[key] * 1000 || Number(episodes[key]) || 0 });
    });
  });
  return items.sort((a, b) => a.order - b.order || a.entry.id - b.entry.id || a.season - b.season || a.episode - b.episode);
}

// Cuándo se vio una película: lo que diga Plex o cuando se marcó en la app; 0 si no se sabe.
function movieSeenTime(entry) {
  const match = readShared(LS.plex, {}).server ? findPlexMatch('movie', entry.id, entry.title, entry.year) : null;
  return (match && match.item.viewCount > 0 && match.item.lastViewedAt * 1000) || Number(entry.watchedAt) || 0;
}

function seenCardHTML(item) {
  const entry = item.entry;
  const tv = entry.type === 'tv';
  const detail = seenList.details[seenKey(item)] || {};
  const image = detail.image || posterOf(entry);
  const when = tv
    ? episodeSeenText(entry.id, entry.title, entry.year, item.season, item.episode)
    : item.time ? 'Vista el ' + new Date(item.time).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Vista';
  const open = tv
    ? 'data-open-episode data-id="' + esc(entry.id) + '" data-season="' + item.season + '" data-episode="' + item.episode + '"'
    : 'data-open-detail data-type="movie" data-id="' + esc(entry.id) + '" data-year="' + esc(entry.year) + '"';
  return '<div class="next-card seen-card" data-seen="' + esc(seenKey(item)) + '">' +
    '<button class="poster-card" type="button" ' + open + '>' +
      '<span class="poster-wrap">' +
        (image ? '<img src="' + esc(imgUrl(image, 'w500')) + '" alt="">' : '<span class="poster-placeholder" aria-hidden="true">' + (tv ? '▶' : '🎬') + '</span>') +
      '</span>' +
      '<span class="next-text">' +
        '<span class="poster-title">' + esc(entry.title) + '</span>' +
        '<span class="poster-meta next-name">' + (tv
          ? 'T' + item.season + ' E' + item.episode + (detail.name ? ' · ' + esc(detail.name) : '')
          : esc(entry.year || '')) + '</span>' +
        '<span class="poster-meta next-when">' + esc(when) + '</span>' +
      '</span>' +
    '</button><span class="seen-tick" aria-hidden="true">✓</span></div>';
}

function seenKey(item) {
  return item.entry.type === 'tv' ? 'tv:' + [item.entry.id, item.season, item.episode].join(':') : 'movie:' + item.entry.id;
}

function seenInnerHTML(type) {
  const items = seenItems(type);
  if (!items.length) return '';
  const shown = items.slice(-seenList.limit);
  return (items.length > shown.length
      ? '<button class="btn secondary more-button seen-more" type="button" data-seen-more>Ver anteriores (' + (items.length - shown.length) + ')</button>' : '') +
    '<h2>' + (type === 'tv' ? 'Ya vistos' : 'Ya vistas') + '</h2>' +
    '<div class="next-list">' + shown.map(seenCardHTML).join('') + '</div>';
}

function seenSectionHTML(type) {
  return '<section class="row-section seen-section" id="seen" data-type="' + type + '">' + seenInnerHTML(type) + '</section>';
}

/* ---------------- Posición de la pantalla ---------------- */

// Lo pendiente es lo que va justo después de lo visto.
function seenStart() {
  const box = $('#seen');
  const next = box && box.childElementCount ? box.nextElementSibling : null;
  if (!next) return 0;
  const view = $('#view');
  // Sin altura de sobra por debajo no se podría dejar arriba. El hueco
  // va como padding inferior del contenedor con scroll (carcasa v41):
  // un min-height en #view empujaría la barra fuera de la pantalla.
  const top = next.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop - parseFloat(getComputedStyle(view).paddingTop) + 1;
  view.style.paddingBottom = '';
  const extra = Math.ceil(top + view.clientHeight) - view.scrollHeight;
  if (extra > 0) view.style.paddingBottom = (36 + extra) + 'px';
  return Math.max(0, Math.round(top));
}

// Ejecuta un cambio sin que se mueva lo que se está mirando.
function keepingPlace(change) {
  const before = $('#seen') ? getScrollY() - seenStart() : null;
  change();
  setScrollY(Math.max(0, seenStart() + (before || 0)));
}

function paintSeen() {
  const box = $('#seen');
  if (!box) return;
  keepingPlace(() => { box.innerHTML = seenInnerHTML(box.dataset.type); });
  watchSeen();
}

// Al entrar en un menú: al principio de lo pendiente, o donde se estaba si se vuelve de una ficha.
function startTab(viewName, back) {
  const start = seenStart();
  setScrollY(back && seenList.back && seenList.back.view === viewName ? Math.max(0, start + seenList.back.offset) : start);
  seenList.back = null;
  watchSeen();
}

// La llaman las fichas antes de abrirse desde un menú.
function rememberPlace() {
  if (SWIPE_TABS.includes(state.view)) seenList.back = { view: state.view, offset: getScrollY() - seenStart() };
}

/* ---------------- Imágenes y nombres ---------------- */

// Solo se piden los de las tarjetas que están a punto de verse.
function watchSeen() {
  if (seenList.observer) seenList.observer.disconnect();
  seenList.queue.length = 0;
  if (!('IntersectionObserver' in window)) return;
  seenList.observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      seenList.observer.unobserve(entry.target);
      seenList.queue.push(entry.target.dataset.seen);
      if (seenList.working < 3) seenWorker();
    });
  }, { rootMargin: '400px 0px' });
  $$('#seen [data-seen]').forEach((card) => {
    if (!seenList.details[card.dataset.seen]) seenList.observer.observe(card);
  });
}

async function seenWorker() {
  seenList.working += 1;
  while (seenList.queue.length) {
    const key = seenList.queue.pop(); // lo último que se ha visto asomar, primero
    const parts = key.split(':');
    try {
      if (parts[0] === 'tv') {
        const list = await episodeList(Number(parts[1]), Number(parts[2]));
        const episode = list.find((item) => item.episode_number === Number(parts[3])) || {};
        seenList.details[key] = { image: episode.still_path || '', name: episode.name || '' };
      } else {
        const data = await tmdbFetch('/movie/' + parts[1]);
        seenList.details[key] = { image: data.backdrop_path || data.poster_path || '' };
      }
    } catch (err) { continue; }
    const card = $('#seen [data-seen="' + key + '"]');
    if (!card) continue;
    const detail = seenList.details[key];
    if (detail.name) $('.next-name', card).textContent = 'T' + parts[2] + ' E' + parts[3] + ' · ' + detail.name;
    if (detail.image) {
      const image = document.createElement('img');
      image.alt = '';
      image.src = imgUrl(detail.image, 'w500');
      $('.poster-wrap', card).firstElementChild.replaceWith(image);
    }
  }
  seenList.working -= 1;
}

document.addEventListener('click', (event) => {
  if (!event.target.closest('[data-seen-more]')) return;
  seenList.limit += SEEN_PAGE;
  paintSeen();
});
