'use strict';

/* Las pantallas principales: Series, Películas y Descubrir. */

const COLLECTION_PAGE = 60;
const collection = {
  tv: { status: 'all', limit: COLLECTION_PAGE },
  movie: { status: 'watched', limit: COLLECTION_PAGE }
};

/* ---------------- Series y Películas ---------------- */

function renderSeries(view) {
  keepingPlace(() => {
    view.innerHTML = '<h1 class="visually-hidden">Series</h1>' + seenSectionHTML('tv') +
      nextEpisodesSectionHTML() +
      continueWatchingHTML('tv') +
      '<section class="row-section" id="collection" data-type="tv"></section>' + tmdbNoteHTML();
    paintCollection();
  });
  watchSeen();
  hydrateNextEpisodes();
  hydrateContinueWatching();
  verifyPlexMovies();
}

function renderMovies(view) {
  keepingPlace(() => {
    view.innerHTML = '<h1 class="visually-hidden">Películas</h1>' + seenSectionHTML('movie') +
      wantedMoviesSectionHTML() +
      continueWatchingHTML('movie') +
      '<section class="row-section" id="collection" data-type="movie"></section>' + tmdbNoteHTML();
    paintCollection();
  });
  watchSeen();
  hydrateWantedMovies();
  hydrateContinueWatching();
  verifyPlexMovies();
}

function tmdbNoteHTML() {
  return '<p class="footer-note">Datos e imágenes de TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>';
}

function collectionCardHTML(entry) {
  const watched = entry.type === 'tv' ? watchedCountForShow(entry.id) : 0;
  const poster = imgUrl(posterOf(entry), 'w342');
  return '<button class="poster-card" type="button" data-open-detail data-type="' + entry.type + '" data-id="' + esc(entry.id) + '" data-year="' + esc(entry.year) + '">' +
    '<span class="poster-wrap">' +
      (poster
        ? '<img src="' + esc(poster) + '" alt="Póster de ' + esc(entry.title) + '" loading="lazy">'
        : '<span class="poster-placeholder" data-missing-poster="' + esc(libraryKey(entry.type, entry.id)) + '" aria-hidden="true">🎬</span>') +
      plexBadgeHTML(entry.type, entry.id, entry.title, entry.year) +
      (entry.favorite ? '<span class="badge fav" title="Favorita">★</span>' : '') +
    '</span>' +
    '<span class="poster-title">' + esc(entry.title) + '</span>' +
    '<span class="poster-meta">' + esc([entry.year, STATUS_LABELS[entry.status] || '', watched ? watched + ' ep. vistos' : ''].filter(Boolean).join(' · ')) + '</span>' +
  '</button>';
}

function paintCollection() {
  const box = $('#collection');
  if (!box) return;
  const type = box.dataset.type;
  const view = collection[type];
  const all = Object.values(getLibrary()).filter((entry) => entry && entry.type === type);
  const entries = all
    .filter((entry) => view.status === 'all' || entry.status === view.status)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const title = '<h2>' + (type === 'tv' ? 'Mis series' : 'Mis películas') + '</h2>';

  if (!all.length) {
    box.innerHTML = title + '<p class="muted">Aquí saldrán las que vayas guardando.</p>' +
      '<button class="btn" type="button" data-nav-go="discover">Descubrir ' + (type === 'tv' ? 'series' : 'películas') + '</button>';
    return;
  }

  const statuses = type === 'tv' ? ['all', 'watching', 'want', 'watched'] : ['watched', 'want', 'all'];
  const names = { all: 'Todas', want: 'Quiero ver', watching: 'Viendo', watched: 'Vistas' };
  box.innerHTML = title +
    '<div class="segmented" role="group" aria-label="Filtrar por estado">' +
      statuses.map((status) => '<button type="button" data-collection-status="' + status + '" aria-pressed="' + (view.status === status) + '" class="' +
        (view.status === status ? 'active' : '') + '">' + names[status] + '</button>').join('') +
    '</div>' +
    (entries.length
      ? '<div class="grid">' + entries.slice(0, view.limit).map(collectionCardHTML).join('') + '</div>'
      : '<div class="empty">No hay ninguna en este apartado.</div>') +
    (entries.length > view.limit
      ? '<button class="btn secondary more-button" type="button" id="collection-more">Ver más (' + (entries.length - view.limit) + ')</button>' : '');

  $$('[data-collection-status]', box).forEach((button) => {
    button.addEventListener('click', () => {
      view.status = button.dataset.collectionStatus;
      view.limit = COLLECTION_PAGE;
      paintCollection();
      verifyPlexMovies();
    });
  });
  const more = $('#collection-more', box);
  if (more) {
    more.addEventListener('click', () => {
      view.limit += COLLECTION_PAGE;
      paintCollection();
      verifyPlexMovies();
    });
  }
  hydratePosters();
}

/* ---------------- Carátulas que faltan ---------------- */

// Lo que se importa de Plex llega sin carátula. Se busca en TMDB solo cuando la
// tarjeta está a punto de verse, y se recuerda en este aparato.
const posterQueue = [];
const postersTried = new Set(); // las que TMDB tampoco tiene
let posterWorkers = 0;
let posterObserver = null;

function posterOf(entry) {
  return entry.poster || readShared(LS.posters, {})[libraryKey(entry.type, entry.id)] || '';
}

function hydratePosters() {
  if (posterObserver) posterObserver.disconnect();
  posterQueue.length = 0;
  const missing = $$('#view [data-missing-poster]').filter((node) => !postersTried.has(node.dataset.missingPoster));
  if (!missing.length) return;
  if (!('IntersectionObserver' in window)) {
    missing.slice(0, 40).forEach(queuePoster);
    return;
  }
  posterObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      posterObserver.unobserve(entry.target);
      queuePoster(entry.target);
    });
  }, { rootMargin: '600px 0px' });
  missing.forEach((node) => posterObserver.observe(node));
}

function queuePoster(node) {
  posterQueue.push(node);
  if (posterWorkers < 4) posterWorker();
}

async function posterWorker() {
  posterWorkers += 1;
  while (posterQueue.length) {
    const node = posterQueue.shift();
    if (!node.isConnected) continue;
    const key = node.dataset.missingPoster;
    if (postersTried.has(key)) continue;
    try {
      const data = await tmdbFetch('/' + key.replace(':', '/'));
      if (!data.poster_path) {
        postersTried.add(key);
        continue;
      }
      const known = readJSON(LS.posters, {});
      known[key] = data.poster_path;
      writeJSON(LS.posters, known);
      const image = document.createElement('img');
      image.src = imgUrl(data.poster_path, 'w342');
      image.alt = '';
      if (node.isConnected) node.replaceWith(image);
    } catch (err) {
      if (err.code === 'HTTP_429' || err.code === 'limite_peticiones') posterQueue.length = 0;
    }
  }
  posterWorkers -= 1;
}

/* ---------------- Descubrir ---------------- */

// Categorías de TMDB. Series y películas usan números distintos para lo mismo.
const CATEGORIES = [
  ['accion', 'Acción', 10759, 28], ['animacion', 'Animación', 16, 16], ['aventura', 'Aventura', 10759, 12],
  ['belica', 'Bélica', 10768, 10752], ['ciencia-ficcion', 'Ciencia ficción', 10765, 878], ['comedia', 'Comedia', 35, 35],
  ['crimen', 'Crimen', 80, 80], ['documental', 'Documental', 99, 99], ['drama', 'Drama', 18, 18],
  ['familiar', 'Familiar', 10751, 10751], ['fantasia', 'Fantasía', 10765, 14], ['historia', 'Historia', 0, 36],
  ['infantil', 'Infantil', 10762, 0], ['misterio', 'Misterio', 9648, 9648], ['musica', 'Música', 0, 10402],
  ['reality', 'Reality', 10764, 0], ['romance', 'Romance', 0, 10749], ['suspense', 'Suspense', 0, 53],
  ['terror', 'Terror', 0, 27], ['western', 'Western', 37, 37]
].map((row) => ({ key: row[0], name: row[1], tv: row[2], movie: row[3] }));

const discover = { run: 0 };

function categoryOptionsHTML() {
  const type = state.searchType;
  return '<option value="">Todas las categorías</option>' + CATEGORIES
    .filter((category) => type === 'all' || category[type])
    .map((category) => '<option value="' + category.key + '"' + (state.category === category.key ? ' selected' : '') + '>' + category.name + '</option>')
    .join('');
}

function renderDiscover(view) {
  // En Descubrir ya no hay botones fijos arriba: directamente las
  // recomendaciones. Calendario, buscar y filtro van agrupados en
  // el botón flotante de abajo, que los despliega en vertical; el
  // filtro abre su panel flotante (en index.html).
  view.innerHTML = '<h1 class="visually-hidden">Descubrir</h1>' +
    '<button type="button" class="category-chip search-chip" id="search-clear" hidden></button>' +
    '<div id="featured-slot"></div>' +
    '<button type="button" class="category-chip" id="category-clear" hidden></button>' +
    '<div id="discover-body"></div>';

  syncSearchUI();
  syncDiscoverFilters();
  $('#search-clear', view).addEventListener('click', () => clearSearch());
  $('#category-clear', view).addEventListener('click', () => {
    state.category = '';
    paintDiscover();
  });
  paintDiscover();
}

/* Filtros de Descubrir en su panel flotante: categoría y
   Todo/Series/Películas. La pastilla de categoría sigue saliendo
   arriba y el botón de filtro (y el principal) se marcan si hay
   un filtro distinto del de serie. */
function syncDiscoverFilters() {
  const select = $('#category-select');
  if (select) {
    select.innerHTML = categoryOptionsHTML();
    select.value = state.category;
  }
  $$('#filter-overlay [data-search-type]').forEach((button) => {
    const active = state.searchType === button.dataset.searchType;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  const filtered = Boolean(state.category) || state.searchType !== 'all';
  const filterButton = $('#filter-button');
  if (filterButton) {
    filterButton.classList.toggle('active', filtered);
    filterButton.setAttribute('aria-label', filtered ? 'Filtrar en Descubrir (filtro activo)' : 'Filtrar en Descubrir');
  }
  syncFabMainMark();
}

function syncFabMainMark() {
  const main = $('#fab-main');
  if (!main) return;
  const marked = Boolean(state.searchQuery.trim() || state.category) || state.searchType !== 'all';
  main.classList.toggle('active', marked);
}

function closeFabGroup() {
  const group = $('#fab-group');
  if (!group || !group.classList.contains('open')) return;
  group.classList.remove('open');
  const main = $('#fab-main');
  if (main) {
    main.setAttribute('aria-expanded', 'false');
    main.setAttribute('aria-label', 'Mostrar calendario, buscar y filtro');
  }
}

function openFilterPanel() {
  const overlay = $('#filter-overlay');
  if (!overlay) return;
  syncDiscoverFilters();
  overlay.hidden = false;
  void overlay.offsetWidth;
  overlay.classList.add('open');
  const button = $('#filter-button');
  if (button) button.setAttribute('aria-expanded', 'true');
}

function closeFilterPanel() {
  const overlay = $('#filter-overlay');
  if (!overlay || overlay.hidden) return;
  overlay.classList.remove('open');
  overlay.hidden = true;
  const button = $('#filter-button');
  if (button) button.setAttribute('aria-expanded', 'false');
}

/* ---------- Búsqueda flotante de Descubrir ----------
   La lupa flotante (abajo, junto al calendario, solo en Descubrir)
   abre la barra de búsqueda flotando sobre el contenido, arriba,
   para que el teclado no la tape. Se cierra con la ✕, tocando fuera
   o al salir de Descubrir. Cerrar no borra la búsqueda: los
   resultados se quedan, la lupa se marca activa y arriba sale una
   pastilla con el texto buscado y ✕ para volver a los destacados. */

let searchWait = null;

function syncSearchUI() {
  const query = state.searchQuery.trim();
  const button = $('#search-button');
  if (button) {
    button.classList.toggle('active', Boolean(query));
    button.setAttribute('aria-label', query ? 'Buscar en Descubrir (buscando «' + query + '»)' : 'Buscar en Descubrir');
  }
  const chip = $('#search-clear');
  if (chip) {
    chip.hidden = !query;
    chip.innerHTML = query ? '«' + esc(query) + '» <span aria-hidden="true">✕</span>' : '';
    chip.setAttribute('aria-label', query ? 'Quitar la búsqueda «' + query + '» y volver a los destacados' : '');
  }
  syncFabMainMark();
}

function openSearchBar() {
  const overlay = $('#search-overlay');
  const input = $('#search-input');
  if (!overlay || !input) return;
  input.value = state.searchQuery;
  overlay.hidden = false;
  // Pintar el estado inicial antes de abrir, para que se vea bajar.
  void overlay.offsetWidth;
  overlay.classList.add('open');
  const button = $('#search-button');
  if (button) button.setAttribute('aria-expanded', 'true');
  input.focus();
  const end = input.value.length;
  try { input.setSelectionRange(end, end); } catch (err) { /* type=search en algún navegador */ }
}

function closeSearchBar() {
  const overlay = $('#search-overlay');
  if (!overlay || overlay.hidden) return;
  overlay.classList.remove('open');
  overlay.hidden = true;
  const button = $('#search-button');
  if (button) button.setAttribute('aria-expanded', 'false');
  const input = $('#search-input');
  if (input) input.blur();
  syncSearchUI();
}

function clearSearch() {
  state.searchQuery = '';
  const input = $('#search-input');
  if (input) input.value = '';
  closeSearchBar();
  if ($('#discover-body')) paintDiscover();
  else syncSearchUI();
}

document.addEventListener('DOMContentLoaded', () => {
  const button = $('#search-button');
  const overlay = $('#search-overlay');
  const input = $('#search-input');
  if (!button || !overlay || !input) return;
  // Botón principal de Descubrir: despliega/repliega en vertical
  // filtro, buscar y calendario. Tocar fuera también repliega.
  const group = $('#fab-group');
  const main = $('#fab-main');
  if (group && main) {
    main.addEventListener('click', () => {
      const open = group.classList.toggle('open');
      main.setAttribute('aria-expanded', String(open));
      main.setAttribute('aria-label', open ? 'Ocultar calendario, buscar y filtro' : 'Mostrar calendario, buscar y filtro');
    });
    document.addEventListener('click', (event) => {
      if (group.classList.contains('open') && !event.target.closest('#fab-group')) closeFabGroup();
    });
    // Al usar una acción, el grupo se repliega.
    ['#filter-button', '#search-button', '#calendar-button'].forEach((selector) => {
      const action = $(selector);
      if (action) action.addEventListener('click', closeFabGroup);
    });
  }
  const filterButton = $('#filter-button');
  const filterOverlay = $('#filter-overlay');
  if (filterButton && filterOverlay) {
    filterButton.addEventListener('click', () => {
      if (filterOverlay.hidden) openFilterPanel();
      else closeFilterPanel();
    });
    $('#filter-close').addEventListener('click', closeFilterPanel);
    filterOverlay.addEventListener('click', (event) => { if (event.target === filterOverlay) closeFilterPanel(); });
    const select = $('#category-select');
    select.addEventListener('change', () => {
      state.category = select.value;
      paintDiscover();
    });
    $$('#filter-overlay [data-search-type]').forEach((typeButton) => {
      typeButton.addEventListener('click', () => {
        state.searchType = typeButton.dataset.searchType;
        const category = CATEGORIES.find((item) => item.key === state.category);
        if (category && state.searchType !== 'all' && !category[state.searchType]) state.category = '';
        paintDiscover();
      });
    });
  }
  button.addEventListener('click', () => {
    if (overlay.hidden) openSearchBar();
    else closeSearchBar();
  });
  $('#search-close').addEventListener('click', closeSearchBar);
  // Tocar fuera de la barra la cierra (la búsqueda se queda).
  overlay.addEventListener('click', (event) => { if (event.target === overlay) closeSearchBar(); });
  input.addEventListener('input', () => {
    state.searchQuery = input.value;
    syncSearchUI();
    clearTimeout(searchWait);
    searchWait = setTimeout(() => { if ($('#discover-body')) paintDiscover(); }, 350);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') closeSearchBar();
    if (event.key === 'Escape') closeSearchBar();
  });
});

function paintDiscover() {
  if (!$('#discover-body')) return;
  discover.run += 1;
  const category = CATEGORIES.find((item) => item.key === state.category);
  const chip = $('#category-clear');
  chip.hidden = !category;
  chip.innerHTML = category ? esc(category.name) + ' <span aria-hidden="true">✕</span>' : '';
  chip.setAttribute('aria-label', category ? 'Quitar el filtro ' + category.name : '');
  syncDiscoverFilters();
  syncSearchUI();
  if (state.searchQuery.trim() || state.category) {
    // Buscando, las recomendaciones se apartan para ver los resultados.
    const slot = $('#featured-slot');
    if (slot) slot.innerHTML = '';
    runSearch();
  } else paintCatalog();
}

// Una página de resultados: por título, por categoría o por las dos cosas.
async function discoverPage(query, type, category, page) {
  const withType = (items, itemsType) => (items || []).map((item) => Object.assign({}, item, { media_type: itemsType }));
  if (query) {
    const data = await tmdbFetch('/search/' + (type === 'all' ? 'multi' : type), { query: query, include_adult: 'false', page: page });
    const items = (type === 'all' ? data.results || [] : withType(data.results, type))
      .filter((item) => item.media_type === 'tv' || item.media_type === 'movie')
      .filter((item) => !category || (category[item.media_type] && (item.genre_ids || []).includes(category[item.media_type])));
    return { items: items, more: page < (data.total_pages || 1) };
  }
  const types = (type === 'all' ? ['tv', 'movie'] : [type]).filter((one) => category[one]);
  const pages = await Promise.all(types.map((one) => tmdbFetch('/discover/' + one, {
    with_genres: category[one], sort_by: 'popularity.desc', include_adult: 'false', page: page
  })));
  const items = pages.reduce((all, data, index) => all.concat(withType(data.results, types[index])), [])
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  return { items: items, more: page < Math.min(500, Math.max.apply(null, pages.map((data) => data.total_pages || 1))) };
}

async function runSearch() {
  const box = $('#discover-body');
  if (!box) return;
  const run = discover.run;
  const query = state.searchQuery.trim();
  const type = state.searchType;
  const category = CATEGORIES.find((item) => item.key === state.category) || null;
  const current = () => box.isConnected && run === discover.run;
  const shown = new Set();
  let page = 0;

  // Al buscar por título y categoría puede no quedar nada en una página: se miran hasta 5.
  async function loadMore() {
    const fresh = [];
    let more = true;
    for (let tries = 0; more && fresh.length < 10 && tries < 5; tries++) {
      const result = await discoverPage(query, type, category, page + 1);
      page += 1;
      more = result.more;
      result.items.forEach((item) => {
        const key = item.media_type + ':' + item.id;
        if (!shown.has(key)) { shown.add(key); fresh.push(item); }
      });
    }
    return { html: fresh.map((item) => posterCardHTML(item)).join(''), more: more };
  }

  box.innerHTML = loadingHTML(query ? 'Buscando «' + query + '»…' : 'Cargando…');
  try {
    const first = await loadMore();
    if (!current()) return;
    if (!first.html) {
      box.innerHTML = '<div class="empty">' + (query
        ? 'Sin resultados para «' + esc(query) + '»' + (category ? ' en ' + category.name + '. Prueba con todas las categorías.' : '. Prueba con el título original o sin acentos.')
        : 'No hay títulos en esta categoría.') + '</div>';
      return;
    }
    box.innerHTML = '<div class="grid">' + first.html + '</div>' +
      (first.more ? '<button class="btn secondary more-button" type="button" id="discover-more">Ver más</button>' : '');
    verifyPlexMovies();
  } catch (err) {
    if (current()) box.innerHTML = errorHTML(err.message, 'retry-search');
    return;
  }
  const button = $('#discover-more', box);
  if (!button) return;
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = 'Cargando…';
    try {
      const next = await loadMore();
      if (!current()) return;
      $('.grid', box).insertAdjacentHTML('beforeend', next.html);
      if (!next.more) button.remove();
      verifyPlexMovies();
    } catch (err) {
      toast(err.message);
    }
    button.disabled = false;
    button.textContent = 'Ver más';
  });
}

async function paintCatalog() {
  const box = $('#discover-body');
  if (!box) return;
  const run = discover.run;
  const current = () => box.isConnected && run === discover.run;
  if (!state.homeCache) {
    box.innerHTML = loadingHTML('Cargando tendencias, series y películas…');
    try {
      const spain = { region: 'ES' };
      const results = await Promise.all([
        tmdbFetch('/trending/all/week'), tmdbFetch('/tv/popular'), tmdbFetch('/movie/popular', spain),
        tmdbFetch('/tv/top_rated'), tmdbFetch('/movie/top_rated', spain), tmdbFetch('/tv/on_the_air'),
        tmdbFetch('/movie/now_playing', spain), tmdbFetch('/movie/upcoming', spain)
      ]);
      const list = (index) => results[index].results || [];
      state.homeCache = {
        trending: list(0).filter((item) => item.media_type === 'tv' || item.media_type === 'movie'),
        tvPopular: list(1), moviePopular: list(2), tvTop: list(3), movieTop: list(4),
        tvOnAir: list(5), movieNow: list(6), movieUpcoming: list(7)
      };
    } catch (err) {
      if (current()) box.innerHTML = errorHTML(err.message, 'retry-home');
      return;
    }
  }
  if (!current()) return;
  const slot = $('#featured-slot');
  if (slot) slot.innerHTML = featuredHTML(state.homeCache.trending);
  box.innerHTML = catalogHTML(state.homeCache, state.searchType);
  bindFeatured();
  topUpFeaturedReserve();
  verifyPlexMovies();
}

function catalogHTML(data, type) {
  const trending = data.trending.filter((item) => type === 'all' || itemType(item) === type);
  // Los destacados no van aquí: se pintan en #featured-slot, tras los botones.
  let html = rowHTML('Tendencias de la semana', trending);
  if (type !== 'movie') {
    html += rowHTML('Series populares', data.tvPopular, 'tv') +
      rowHTML('Series en emisión', data.tvOnAir, 'tv') +
      rowHTML('Series mejor valoradas', data.tvTop, 'tv');
  }
  if (type !== 'tv') {
    html += rowHTML('Películas populares', data.moviePopular, 'movie') +
      rowHTML('En cartelera', data.movieNow, 'movie') +
      rowHTML('Próximos estrenos', data.movieUpcoming, 'movie') +
      rowHTML('Películas mejor valoradas', data.movieTop, 'movie');
  }
  return html + tmdbNoteHTML();
}

/* Destacados: lo más visto de la semana que aún no está en tu lista.
   Tras los botones en Descubrir, siempre el mismo número visible: al
   eliminar una recomendación (papelera o +), otra ocupa su lugar desde
   una reserva de candidatas; si la reserva se agota, se piden más
   páginas de tendencias a TMDB. */

const FEATURED_COUNT = 10;
const featuredReserve = { page: 1, loading: false };

function featuredEligible(item, shown) {
  const type = itemType(item);
  return Boolean(item.backdrop_path) &&
    (state.searchType === 'all' || type === state.searchType) &&
    !getLibraryEntry(type, item.id) && !isDismissed(type, item.id) &&
    !(shown && shown.has(type + ':' + item.id));
}

function featuredCandidates(shown) {
  return (state.homeCache ? state.homeCache.trending : [])
    .filter((item) => featuredEligible(item, shown));
}

function featuredHTML(items) {
  const fresh = items.filter((item) => featuredEligible(item)).slice(0, FEATURED_COUNT);
  if (!fresh.length) return '';
  return '<section class="row-section featured"><h2>Destacados de la semana</h2>' +
    '<div class="hero-row">' + fresh.map(heroHTML).join('') + '</div></section>';
}

// Si quedan pocas candidatas de reserva, se trae la siguiente página de
// tendencias en segundo plano para que el relleno sea inmediato.
async function topUpFeaturedReserve() {
  if (!state.homeCache || featuredReserve.loading || featuredReserve.page >= 10) return;
  const shown = new Set($$('.hero').map((card) => card.dataset.type + ':' + card.dataset.id));
  if (featuredCandidates(shown).length >= 3) return;
  featuredReserve.loading = true;
  try {
    const data = await tmdbFetch('/trending/all/week', { page: featuredReserve.page + 1 });
    featuredReserve.page += 1;
    const known = new Set(state.homeCache.trending.map((item) => itemType(item) + ':' + item.id));
    (data.results || [])
      .filter((item) => (item.media_type === 'tv' || item.media_type === 'movie') &&
        !known.has(item.media_type + ':' + item.id))
      .forEach((item) => state.homeCache.trending.push(item));
  } catch (err) { /* sin reserva nueva: se rellena con lo que haya */ }
  featuredReserve.loading = false;
}

function heroButtonHTML(saved) {
  const label = saved ? 'Quitar de mi lista' : 'Añadir a mi lista';
  return '<button class="hero-list' + (saved ? ' on' : '') + '" type="button" data-hero-list aria-label="' + label + '" title="' + label + '">' +
    actionIconHTML(saved ? 'remove' : 'add') + '</button>';
}

function heroTrashHTML() {
  return '<button class="hero-trash" type="button" data-hero-trash aria-label="Descartar: que no salga en destacados" ' +
    'title="Descartar: que no salga en destacados">' + actionIconHTML('remove') + '</button>';
}

function heroHTML(item) {
  const type = itemType(item);
  return '<article class="hero" data-type="' + type + '" data-id="' + item.id + '">' +
    '<img class="backdrop" src="' + esc(imgUrl(item.backdrop_path, 'w1280')) + '" alt="" loading="lazy">' +
    '<button class="hero-open" type="button" data-open-detail data-type="' + type + '" data-id="' + item.id + '">' +
      '<span class="chip">' + typeLabel(type) + '</span>' +
      (findPlexMatch(type, item.id, itemTitle(item), itemYear(item)) ? ' <span class="chip plex-chip">EN TU PLEX</span>' : '') +
      '<strong class="hero-title">' + esc(itemTitle(item)) + '</strong>' +
      '<span class="hero-text">' + esc(item.overview || '') + '</span>' +
    '</button>' + heroTrashHTML() + heroButtonHTML(false) +
  '</article>';
}

// Al pulsar el + o la papelera, el título desaparece de los destacados
// en el momento. El + lo guarda en «Quiero verla»; la papelera lo descarta
// y no vuelve a salir en destacados (también en tus otros aparatos).
function bindHeroCard(card) {
  const list = $('[data-hero-list]', card);
  const trash = $('[data-hero-trash]', card);
  if (list) list.addEventListener('click', (event) => featuredAction(event, false));
  if (trash) trash.addEventListener('click', (event) => featuredAction(event, true));
}

function bindFeatured() {
  $$('.hero').forEach(bindHeroCard);
}

// Mete la siguiente candidata de la reserva en el hueco que queda libre,
// para que siempre se vea el mismo número de recomendaciones.
async function refillFeatured(row, index) {
  if (!row || !row.isConnected) return;
  const shown = new Set($$('.hero', row).map((card) => card.dataset.type + ':' + card.dataset.id));
  let next = featuredCandidates(shown)[0];
  if (!next) {
    await topUpFeaturedReserve();
    if (!row.isConnected) return;
    next = featuredCandidates(shown)[0];
  }
  if (!next) {
    if (!row.children.length) {
      const section = row.closest('.featured');
      if (section) section.remove();
    }
    return;
  }
  const holder = document.createElement('div');
  holder.innerHTML = heroHTML(next);
  const card = holder.firstElementChild;
  const reference = row.children[Math.min(index, row.children.length)] || null;
  row.insertBefore(card, reference);
  bindHeroCard(card);
  topUpFeaturedReserve();
}

function featuredAction(event, trash) {
  const card = event.currentTarget.closest('.hero');
  const type = card.dataset.type;
  const item = state.homeCache.trending.find((candidate) => candidate.id === Number(card.dataset.id) && itemType(candidate) === type);
  if (!item) return;
  if (trash) {
    dismissTitle(type, item.id);
    toast('Descartada de destacados: ' + itemTitle(item));
  } else {
    upsertLibraryEntry(type, item, { status: 'want' });
    toast('Guardada en «Quiero verla»: ' + itemTitle(item));
  }
  const row = card.closest('.hero-row');
  const index = row ? Array.from(row.children).indexOf(card) : 0;
  card.classList.add('hero-gone');
  setTimeout(() => {
    card.remove();
    refillFeatured(row, index);
  }, 260);
}
