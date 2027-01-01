'use strict';

/* Las pantallas principales: Series, Películas y Descubrir. */

const COLLECTION_PAGE = 60;
const collection = {
  tv: { status: 'all', limit: COLLECTION_PAGE },
  movie: { status: 'watched', limit: COLLECTION_PAGE }
};

/* ---------------- Series y Películas ---------------- */

function renderSeries(view) {
  view.innerHTML = '<h1>Series</h1>' +
    nextEpisodesSectionHTML() +
    continueWatchingHTML('tv') +
    '<section class="row-section" id="collection" data-type="tv"></section>' + tmdbNoteHTML();
  paintCollection();
  hydrateNextEpisodes();
  hydrateContinueWatching();
  verifyPlexMovies();
}

function renderMovies(view) {
  view.innerHTML = '<h1>Películas</h1>' +
    wantedMoviesSectionHTML() +
    continueWatchingHTML('movie') +
    '<section class="row-section" id="collection" data-type="movie"></section>' + tmdbNoteHTML();
  paintCollection();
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

function renderDiscover(view) {
  const chips = [['all', 'Todo'], ['tv', 'Series'], ['movie', 'Películas']];
  view.innerHTML = '<h1>Descubrir</h1>' +
    '<label class="field search-field"><span class="visually-hidden">Buscar series y películas</span>' +
      '<input id="search-input" type="search" autocomplete="off" enterkeyhint="search" placeholder="Buscar series y películas" value="' + esc(state.searchQuery) + '"></label>' +
    '<div class="filter-chips" role="group" aria-label="Filtrar">' +
      chips.map((chip) => '<button type="button" data-search-type="' + chip[0] + '" aria-pressed="' + (state.searchType === chip[0]) + '" class="' +
        (state.searchType === chip[0] ? 'active' : '') + '">' + chip[1] + '</button>').join('') +
    '</div><div id="discover-body"></div>';

  const input = $('#search-input', view);
  let wait = null;
  input.addEventListener('input', () => {
    state.searchQuery = input.value;
    clearTimeout(wait);
    wait = setTimeout(paintDiscover, 350);
  });
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
  $$('[data-search-type]', view).forEach((button) => {
    button.addEventListener('click', () => {
      state.searchType = button.dataset.searchType;
      $$('[data-search-type]', view).forEach((other) => {
        other.classList.toggle('active', other === button);
        other.setAttribute('aria-pressed', String(other === button));
      });
      paintDiscover();
    });
  });
  paintDiscover();
}

function paintDiscover() {
  if (!$('#discover-body')) return;
  if (state.searchQuery.trim()) runSearch();
  else paintCatalog();
}

async function runSearch() {
  const box = $('#discover-body');
  if (!box) return;
  const query = state.searchQuery.trim();
  const type = state.searchType;
  box.innerHTML = loadingHTML('Buscando «' + query + '»…');
  const current = () => box.isConnected && state.searchQuery.trim() === query && state.searchType === type;
  try {
    const data = await tmdbFetch('/search/' + (type === 'all' ? 'multi' : type), { query: query, include_adult: 'false' });
    if (!current()) return;
    const results = (data.results || [])
      .map((item) => (type === 'all' ? item : Object.assign({}, item, { media_type: type })))
      .filter((item) => item.media_type === 'tv' || item.media_type === 'movie');
    box.innerHTML = results.length
      ? '<div class="grid">' + results.map((item) => posterCardHTML(item)).join('') + '</div>'
      : '<div class="empty">Sin resultados para «' + esc(query) + '». Prueba con el título original o sin acentos.</div>';
    verifyPlexMovies();
  } catch (err) {
    if (current()) box.innerHTML = errorHTML(err.message, 'retry-search');
  }
}

async function paintCatalog() {
  const box = $('#discover-body');
  if (!box) return;
  const current = () => box.isConnected && !state.searchQuery.trim();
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
  box.innerHTML = catalogHTML(state.homeCache, state.searchType);
  bindHero();
  verifyPlexMovies();
}

function catalogHTML(data, type) {
  const trending = data.trending.filter((item) => type === 'all' || itemType(item) === type);
  let html = heroHTML(trending.find((item) => item.backdrop_path) || trending[0]) +
    rowHTML('Tendencias de la semana', trending);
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

function heroHTML(hero) {
  if (!hero) return '';
  const type = itemType(hero);
  const saved = Boolean(getLibraryEntry(type, hero.id));
  return '<section class="hero">' +
    (hero.backdrop_path ? '<img class="backdrop" src="' + esc(imgUrl(hero.backdrop_path, 'w1280')) + '" alt="">' : '') +
    '<div class="hero-content">' +
      '<span class="chip">' + typeLabel(type) + ' en tendencia</span>' +
      (findPlexMatch(type, hero.id, itemTitle(hero), itemYear(hero)) ? ' <span class="chip plex-chip">EN TU PLEX</span>' : '') +
      '<h2 class="hero-title">' + esc(itemTitle(hero)) + '</h2>' +
      '<p>' + esc(hero.overview || '') + '</p>' +
      '<div class="hero-actions">' +
        '<button class="btn" type="button" data-hero-add="' + type + '" data-id="' + hero.id + '"' + (saved ? ' disabled' : '') + '>' +
          (saved ? '✓ Guardada' : '+ Quiero verla') + '</button>' +
        '<button class="btn translucent" type="button" data-open-detail data-type="' + type + '" data-id="' + hero.id + '">Ver ficha</button>' +
      '</div>' +
    '</div></section>';
}

function bindHero() {
  const button = $('[data-hero-add]');
  if (!button) return;
  button.addEventListener('click', () => {
    const item = state.homeCache.trending.find((candidate) => candidate.id === Number(button.dataset.id));
    if (!item) return;
    if (!getLibraryEntry(button.dataset.heroAdd, item.id)) {
      upsertLibraryEntry(button.dataset.heroAdd, item, { status: 'want' });
      toast('Guardada en «Quiero verla»: ' + itemTitle(item));
    }
    button.textContent = '✓ Guardada';
    button.disabled = true;
  });
}
