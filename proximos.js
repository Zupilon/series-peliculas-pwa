'use strict';

/* «Tus próximos capítulos», en Series.
   Por cada serie en estado «Viendo» busca en TMDB el capítulo que sigue al
   más avanzado que tengas visto. Primero salen los que ya puedes ver (las
   series que has visto más recientemente delante) y después los que están
   por estrenar, por fecha. */

const NEXT_MAX_SHOWS = 30;
const NEXT_CACHE_MS = 30 * 60 * 1000;

const nextEpisodes = {
  shows: {},        // id -> { at, data, seasons: { n: episodios } }
  items: null,      // último resultado, para pintar sin esperar
  failed: 0,
  run: 0
};

function watchingShows() {
  const library = getLibrary();
  const watched = getWatched();
  return Object.keys(library)
    .map((key) => library[key])
    .filter((entry) => entry && entry.type === 'tv' && entry.status === 'watching' && entry.id)
    .map((entry) => {
      const times = Object.values(watched[libraryKey('tv', entry.id)] || {}).map(Number).filter(Boolean);
      return { entry: entry, last: times.length ? Math.max.apply(null, times) : Number(entry.updatedAt) || 0 };
    })
    .sort((a, b) => b.last - a.last)
    .slice(0, NEXT_MAX_SHOWS);
}

// El capítulo visto más avanzado, sin contar especiales (temporada 0).
function furthestWatched(showId) {
  let best = { season: 0, episode: 0 };
  Object.keys(getWatched()[libraryKey('tv', showId)] || {}).forEach((key) => {
    const parts = key.split(':').map(Number);
    if (!parts[0] || !parts[1]) return;
    if (parts[0] > best.season || (parts[0] === best.season && parts[1] > best.episode)) {
      best = { season: parts[0], episode: parts[1] };
    }
  });
  return best;
}

function todayISO() {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}

async function cachedShow(id) {
  const saved = nextEpisodes.shows[id];
  if (saved && Date.now() - saved.at < NEXT_CACHE_MS) return saved;
  const data = await tmdbFetch('/tv/' + id);
  nextEpisodes.shows[id] = { at: Date.now(), data: data, seasons: {} };
  return nextEpisodes.shows[id];
}

async function cachedSeason(show, id, number) {
  if (!show.seasons[number]) {
    const data = await tmdbFetch('/tv/' + id + '/season/' + number);
    show.seasons[number] = data.episodes || [];
  }
  return show.seasons[number];
}

async function findNextEpisode(candidate) {
  const id = candidate.entry.id;
  const from = furthestWatched(id);
  const show = await cachedShow(id);
  const seasons = (show.data.seasons || [])
    .filter((season) => season.season_number > 0 && season.season_number >= from.season && season.episode_count > 0)
    .map((season) => season.season_number)
    .sort((a, b) => a - b);
  for (let i = 0; i < seasons.length; i += 1) {
    const episodes = await cachedSeason(show, id, seasons[i]);
    const next = episodes.find((episode) => seasons[i] > from.season || episode.episode_number > from.episode);
    if (!next) continue;
    // Sin fecha de estreno todavía no hay nada que enseñar.
    if (!next.air_date) return null;
    return {
      id: id,
      title: itemTitle(show.data) || candidate.entry.title,
      year: itemYear(show.data) || candidate.entry.year || '',
      backdrop: next.still_path || show.data.backdrop_path || '',
      season: seasons[i],
      episode: next.episode_number,
      name: next.name || '',
      airDate: next.air_date,
      runtime: next.runtime || 0,
      last: candidate.last
    };
  }
  return null;
}

function nextEpisodesSectionHTML() {
  if (!watchingShows().length) return '';
  return '<section class="row-section" id="next-episodes">' + nextEpisodesInnerHTML() + '</section>';
}

function airText(airDate) {
  const today = todayISO();
  if (airDate <= today) return '';
  const date = new Date(airDate + 'T12:00:00');
  const days = Math.round((date - new Date(today + 'T12:00:00')) / 86400000);
  if (days === 1) return 'Mañana';
  return 'Se estrena el ' + formatDate(airDate);
}

function nextCardHTML(item) {
  const code = 'T' + item.season + ' E' + item.episode;
  const soon = airText(item.airDate);
  const meta = soon || (item.runtime ? item.runtime + ' min' : 'Disponible');
  return '<div class="next-card' + (soon ? ' soon' : '') + '">' +
    '<button class="poster-card" type="button" data-open-episode data-id="' + esc(item.id) + '" data-season="' + item.season + '" data-episode="' + item.episode + '">' +
      '<span class="poster-wrap">' +
        (item.backdrop
          ? '<img src="' + esc(imgUrl(item.backdrop, 'w500')) + '" alt="" loading="lazy">'
          : '<span class="poster-placeholder" aria-hidden="true">▶</span>') +
        plexEpisodeBadgeHTML(item.id, item.title, item.year, item.season, item.episode) +
      '</span>' +
      '<span class="next-text">' +
        '<span class="poster-title">' + esc(item.title) + '</span>' +
        '<span class="poster-meta next-name">' + code + ' · ' + esc(item.name || 'Episodio ' + item.episode) + '</span>' +
        '<span class="poster-meta next-when">' + esc(meta) + '</span>' +
      '</span>' +
    '</button>' +
    (soon ? '' :
      '<button class="check-button next-check" type="button" data-next-watched="' + esc(item.id) + '" ' +
        'aria-label="Marcar como visto: ' + esc(item.title) + ', temporada ' + item.season + ', episodio ' + item.episode + '">✓</button>') +
  '</div>';
}

function nextEpisodesInnerHTML() {
  const title = '<h2>Tus próximos capítulos</h2>';
  const items = nextEpisodes.items;
  if (!items) return title + '<p class="muted">Buscando por dónde ibas…</p>';
  if (items.length) return title + '<div class="next-list">' + items.map(nextCardHTML).join('') + '</div>';
  if (nextEpisodes.failed) {
    return title + '<p class="muted">No se han podido cargar. Comprueba tu conexión.</p>' +
      '<button class="btn secondary small-btn" type="button" id="next-retry">Reintentar</button>';
  }
  return title + '<p class="muted">Estás al día: no hay capítulos nuevos con fecha en las series que estás viendo.</p>';
}

function paintNextEpisodes() {
  const box = $('#next-episodes');
  if (!box) return;
  box.innerHTML = nextEpisodesInnerHTML();
  const retry = $('#next-retry', box);
  if (retry) retry.addEventListener('click', hydrateNextEpisodes);
  $$('[data-next-watched]', box).forEach((button) => {
    button.addEventListener('click', () => markNextWatched(button));
  });
}

async function hydrateNextEpisodes() {
  if (!$('#next-episodes')) return;
  const run = nextEpisodes.run += 1;
  paintNextEpisodes();
  const queue = watchingShows();
  const found = [];
  let failed = 0;
  async function worker() {
    while (queue.length) {
      const candidate = queue.shift();
      try {
        const item = await findNextEpisode(candidate);
        if (item) found.push(item);
      } catch (err) {
        failed += 1; // una serie que falle no debe ocultar las demás
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (run !== nextEpisodes.run) return; // ya hay una búsqueda más reciente
  const today = todayISO();
  const ready = found.filter((item) => item.airDate <= today).sort((a, b) => b.last - a.last);
  const soon = found.filter((item) => item.airDate > today).sort((a, b) => a.airDate.localeCompare(b.airDate));
  nextEpisodes.items = ready.concat(soon);
  nextEpisodes.failed = failed;
  paintNextEpisodes();
  if (await refreshPlexEpisodes(nextEpisodes.items) && run === nextEpisodes.run) paintNextEpisodes();
}

async function markNextWatched(button) {
  const id = Number(button.dataset.nextWatched);
  const item = (nextEpisodes.items || []).find((candidate) => Number(candidate.id) === id);
  if (!item) return;
  button.disabled = true;
  button.classList.add('on');
  setEpisodeWatched(id, item.season, item.episode, true);
  toast('Visto: ' + item.title + ' T' + item.season + ' E' + item.episode);
  paintSeen();
  paintCollection();
  await hydrateNextEpisodes();
  await writeBackNextToPlex(item);
}

async function writeBackNextToPlex(item, watched = true) {
  const plex = getPlex();
  if (!plex.server || !plex.writeBack) return;
  const match = findPlexMatch('tv', item.id, item.title, '');
  if (!match || match.approximate) return;
  try {
    const episodes = await fetchPlexEpisodes(match.item.ratingKey);
    const episode = episodes.find((candidate) => candidate.season === item.season && candidate.episode === item.episode);
    if (episode) await maybeWriteBackToPlex(match, episode.ratingKey, watched);
  } catch (err) {
    toast('Se guardó en Visto y No Visto, pero no se pudo leer Plex.');
  }
}

/* «Películas que quieres ver», en Películas. */

const wantedMovies = { data: {}, run: 0 };
const WANTED_DETAILS = 40; // de cuántas se piden foto, duración y estreno

function wantedEntries() {
  return Object.values(getLibrary())
    .filter((entry) => entry && entry.type === 'movie' && entry.status === 'want' && entry.id)
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

function wantedMoviesSectionHTML() {
  return '<section class="row-section" id="wanted-movies">' + wantedMoviesInnerHTML() + '</section>';
}

function wantedCardHTML(entry) {
  const extra = wantedMovies.data[entry.id] || {};
  const image = extra.backdrop || posterOf(entry) || extra.poster;
  const soon = extra.release ? airText(extra.release) : '';
  return '<div class="next-card' + (soon ? ' soon' : '') + '">' +
    '<button class="poster-card" type="button" data-open-detail data-type="movie" data-id="' + esc(entry.id) + '" data-year="' + esc(entry.year) + '">' +
      '<span class="poster-wrap">' +
        (image
          ? '<img src="' + esc(imgUrl(image, 'w500')) + '" alt="" loading="lazy">'
          : '<span class="poster-placeholder" data-missing-poster="movie:' + esc(entry.id) + '" aria-hidden="true">🎬</span>') +
        plexBadgeHTML('movie', entry.id, entry.title, entry.year) +
      '</span>' +
      '<span class="next-text">' +
        '<span class="poster-title">' + esc(entry.title) + '</span>' +
        '<span class="poster-meta">' + esc([entry.year, extra.runtime ? extra.runtime + ' min' : ''].filter(Boolean).join(' · ')) + '</span>' +
        (soon ? '<span class="poster-meta next-when">' + esc(soon) + '</span>' : '') +
      '</span>' +
    '</button>' +
    (soon ? '' :
      '<button class="check-button next-check" type="button" data-wanted-watched="' + esc(entry.id) + '" ' +
        'aria-label="Marcar como vista: ' + esc(entry.title) + '">✓</button>') +
  '</div>';
}

function wantedMoviesInnerHTML() {
  const entries = wantedEntries();
  return '<h2>Películas que quieres ver</h2>' + (entries.length
    ? '<div class="next-list">' + entries.map(wantedCardHTML).join('') + '</div>'
    : '<p class="muted">Todavía no hay ninguna. Búscala en Descubrir y márcala como «Quiero verla».</p>');
}

function paintWantedMovies() {
  const box = $('#wanted-movies');
  if (!box) return;
  box.innerHTML = wantedMoviesInnerHTML();
  $$('[data-wanted-watched]', box).forEach((button) => {
    button.addEventListener('click', () => markWantedWatched(Number(button.dataset.wantedWatched)));
  });
}

async function hydrateWantedMovies() {
  if (!$('#wanted-movies')) return;
  const run = wantedMovies.run += 1;
  paintWantedMovies();
  const queue = wantedEntries().slice(0, WANTED_DETAILS).filter((entry) => !wantedMovies.data[entry.id]);
  if (queue.length) {
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift().id;
        try {
          const data = await tmdbFetch('/movie/' + id);
          wantedMovies.data[id] = { backdrop: data.backdrop_path || '', poster: data.poster_path || '', runtime: data.runtime || 0, release: data.release_date || '' };
        } catch (err) { /* se queda con el póster */ }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (run !== wantedMovies.run) return;
    paintWantedMovies();
  }
  hydratePosters();
  verifyPlexMovies();
}

async function markWantedWatched(id) {
  const entry = getLibraryEntry('movie', id);
  if (!entry) return;
  const library = getLibrary();
  library[libraryKey('movie', id)] = Object.assign({}, entry, { status: 'watched', watchedAt: Date.now(), updatedAt: Date.now() });
  saveLibrary(library);
  toast('Vista: ' + entry.title);
  paintWantedMovies();
  paintSeen();
  paintCollection();
  const match = findPlexMatch('movie', id, entry.title, entry.year);
  if (match) await maybeWriteBackToPlex(match, match.item.ratingKey, true);
}
