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

/* ---------------- Calendario de estrenos ----------------
   Botón flotante: abre un calendario mensual con todos los capítulos
   futuros con fecha conocida en TMDB de las series de tu lista (la
   temporada en emisión y la siguiente si ya está anunciada; sin fecha
   en TMDB no se inventa ninguna) y el estreno de las películas que
   quieres ver. Con el botón flotante «Destacados» activado se suman
   además los estrenos más destacados de TMDB de ese mes, marcados
   como tales; sin activar, solo los de tu lista. */

const calendar = {
  month: null, events: null, loading: false,
  /* Día tocado en la rejilla ('AAAA-MM-DD' o null): sus tarjetas de
     la lista inferior quedan destacadas. Se limpia al cambiar de mes. */
  selectedDay: null,
  featured: (() => { try { return localStorage.getItem('sp_cal_destacados') === '1'; } catch (err) { return false; } })(),
  /* Destacados por mes: clave 'AAAA-MM' -> lista (o null cargando).
     Así ir y volver entre meses no repite peticiones. */
  featuredByMonth: {}
};

function calendarMonthKey(date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
}

async function loadCalendarEvents() {
  const today = todayISO();
  const library = Object.values(getLibrary()).filter((entry) => entry && entry.id);
  const shows = library.filter((entry) => entry.type === 'tv' && entry.status !== 'watched').slice(0, 40);
  const movies = library.filter((entry) => entry.type === 'movie' && entry.status === 'want').slice(0, 40);
  const events = [];
  const queue = shows.map((entry) => ({ kind: 'tv', entry: entry }))
    .concat(movies.map((entry) => ({ kind: 'movie', entry: entry })));
  async function worker() {
    while (queue.length) {
      const job = queue.shift();
      try {
        if (job.kind === 'tv') {
          /* Reutiliza la caché de «Tus próximos capítulos» (30 min) y sus
             temporadas ya cargadas: no se repiten peticiones. */
          const show = await cachedShow(job.entry.id);
          const data = show.data;
          const next = data.next_episode_to_air;
          const seasons = (data.seasons || [])
            .filter((season) => season.season_number > 0 && season.episode_count > 0)
            .sort((a, b) => a.season_number - b.season_number);
          /* Temporada en emisión (la del próximo capítulo, o la primera
             con estreno futuro si aún no hay próximo) y la siguiente. */
          let start = next ? seasons.findIndex((season) => season.season_number === next.season_number) : -1;
          if (start < 0) start = seasons.findIndex((season) => season.air_date && season.air_date >= today);
          const wanted = start >= 0 ? seasons.slice(start, start + 2) : [];
          let added = 0;
          for (let i = 0; i < wanted.length; i += 1) {
            const episodes = await cachedSeason(show, job.entry.id, wanted[i].season_number);
            episodes.forEach((episode) => {
              if (!episode.air_date || episode.air_date < today) return;
              added += 1;
              events.push({
                date: episode.air_date, type: 'tv', id: job.entry.id,
                poster: data.poster_path || posterOf(job.entry) || '',
                title: itemTitle(data) || job.entry.title,
                detail: 'T' + wanted[i].season_number + ' E' + episode.episode_number + (episode.name ? ' · ' + episode.name : ''),
                season: wanted[i].season_number, episode: episode.episode_number, mine: true
              });
            });
          }
          /* Si la temporada no trae fechas, al menos el próximo capítulo. */
          if (!added && next && next.air_date && next.air_date >= today) {
            events.push({
              date: next.air_date, type: 'tv', id: job.entry.id,
              poster: data.poster_path || posterOf(job.entry) || '',
              title: itemTitle(data) || job.entry.title,
              detail: 'T' + next.season_number + ' E' + next.episode_number + (next.name ? ' · ' + next.name : ''),
              season: next.season_number, episode: next.episode_number, mine: true
            });
          }
          continue;
        }
        const data = await tmdbFetch('/movie/' + job.entry.id);
        if (data.release_date && data.release_date >= today) {
          events.push({
            date: data.release_date, type: 'movie', id: job.entry.id,
            poster: data.poster_path || posterOf(job.entry) || '',
            title: itemTitle(data) || job.entry.title, detail: 'Estreno', mine: true
          });
        }
      } catch (err) { /* un título que falle no oculta los demás */ }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  events.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  return events;
}

/* Estrenos más destacados de TMDB de un mes concreto, por
   popularidad: películas con estreno en ese mes y series nuevas con
   primera emisión en ese mes (discover por rango de fechas). Antes
   (v45) se pedían una sola vez los próximos estrenos/en emisión, que
   solo cubren fechas cercanas, y al filtrar por mes solo salía
   enero. Se excluye lo que ya está en tu lista para no duplicar.
   Solo se piden cuando el botón «Destacados» está activo, y quedan
   en caché por mes. Un mes sin fechas conocidas sale vacío. */
async function loadFeaturedMonth(month) {
  const today = todayISO();
  const key = calendarMonthKey(month);
  const firstDay = key + '-01';
  const lastDay = key + '-' + String(new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()).padStart(2, '0');
  if (lastDay < today) return [];
  const from = firstDay < today ? today : firstDay;
  const mine = new Set(Object.values(getLibrary())
    .filter((entry) => entry && entry.id)
    .map((entry) => entry.type + ':' + Number(entry.id)));
  const found = new Map();
  /* Solo estrenos relevantes en España: con póster, título traducido
     (nada de títulos en japonés/coreano sin traducir), sinopsis en
     español y algo de popularidad o votos. Mejor pocos y conocidos
     que muchos raros de relleno. */
  const nonLatinTitle = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff]/;
  function add(item, type, date, detail) {
    if (!item || !item.id || !date || date < from || date > lastDay) return;
    if (!item.poster_path) return;
    const title = itemTitle(item);
    if (!title || nonLatinTitle.test(title)) return;
    if (!item.overview || !String(item.overview).trim()) return;
    const popularity = item.popularity || 0;
    const votes = item.vote_count || 0;
    if (popularity < 4 && votes < 20) return;
    const itemKey = type + ':' + Number(item.id);
    if (mine.has(itemKey) || found.has(itemKey)) return;
    found.set(itemKey, {
      date: date, type: type, id: item.id, poster: item.poster_path || '',
      title: title, detail: detail, mine: false,
      popularity: popularity
    });
  }
  /* Dos páginas por tipo: tras filtrar, la primera sola puede quedarse
     corta en meses lejanos. */
  const jobs = [];
  [1, 2].forEach((page) => {
    jobs.push(tmdbFetch('/discover/movie', {
      language: 'es-ES', region: 'ES',
      sort_by: 'popularity.desc', include_adult: 'false',
      'primary_release_date.gte': from, 'primary_release_date.lte': lastDay, page: page
    }).then((data) =>
      (data.results || []).forEach((item) => add(item, 'movie', item.release_date, 'Destacado · Estreno'))));
    jobs.push(tmdbFetch('/discover/tv', {
      language: 'es-ES',
      sort_by: 'popularity.desc', include_adult: 'false',
      'first_air_date.gte': from, 'first_air_date.lte': lastDay, page: page
    }).then((data) =>
      (data.results || []).forEach((item) => add(item, 'tv', item.first_air_date, 'Destacado · Nueva serie'))));
  });
  const results = await Promise.all(jobs.map((job) => job.catch(() => null)));
  if (results.every((result) => result === null)) throw new Error('sin destacados');
  return Array.from(found.values())
    .sort((a, b) => b.popularity - a.popularity)
    .slice(0, 20)
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

/* Pide los destacados del mes visible y sus vecinos (las tres
   páginas del carrusel), solo los que no estén ya en caché. */
function ensureFeaturedEvents() {
  if (!calendar.featured || !calendar.month) return;
  [-1, 0, 1].forEach((step) => {
    const month = new Date(calendar.month.getFullYear(), calendar.month.getMonth() + step, 1);
    const key = calendarMonthKey(month);
    if (key in calendar.featuredByMonth) return;
    calendar.featuredByMonth[key] = null;
    loadFeaturedMonth(month).then((events) => {
      calendar.featuredByMonth[key] = events;
    }).catch(() => {
      calendar.featuredByMonth[key] = [];
      if (step === 0) toast('No se han podido cargar los destacados.');
    }).then(() => {
      const overlay = $('#calendar-overlay');
      if (overlay && !overlay.hidden && calendar.featured) paintCalendar();
    });
  });
}

function calendarPageHTML(month) {
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const first = new Date(year, monthIndex, 1);
  const startOffset = (first.getDay() + 6) % 7; // lunes primero
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const key = calendarMonthKey(month);
  const featuredMonth = calendar.featured ? calendar.featuredByMonth[key] : null;
  const visible = (calendar.events || []).concat(featuredMonth || []);
  const monthEvents = visible
    .filter((event) => event.date.slice(0, 7) === key)
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const byDay = {};
  monthEvents.forEach((event) => {
    const day = Number(event.date.slice(8, 10));
    if (!byDay[day]) byDay[day] = [];
    byDay[day].push(event);
  });
  let cells = '';
  for (let i = 0; i < startOffset; i++) cells += '<span class="cal-day empty-day"></span>';
  for (let day = 1; day <= daysInMonth; day++) {
    const dateISO = key + '-' + String(day).padStart(2, '0');
    const dayEvents = byDay[day] || [];
    const selected = calendar.selectedDay === dateISO;
    cells += '<button type="button" class="cal-day' + (dateISO === todayISO() ? ' today' : '') +
      (dayEvents.length ? ' has' : '') + (selected ? ' selected' : '') + '"' +
      ' data-cal-day="' + dateISO + '" aria-pressed="' + (selected ? 'true' : 'false') + '"' +
      ' aria-label="Día ' + day + (dayEvents.length ? ', ' + dayEvents.length + ' estreno' + (dayEvents.length === 1 ? '' : 's') : ', sin estrenos') + '">' +
      '<strong>' + day + '</strong>' +
      dayEvents.slice(0, 2).map((event) => '<i class="cal-dot' + (event.mine ? '' : ' tmdb') + '"></i>').join('') +
      '</button>';
  }
  const list = monthEvents.length
    ? monthEvents.map((event) =>
        '<button class="cal-event' + (calendar.selectedDay === event.date ? ' day-highlight' : '') +
          '" type="button" data-cal-open data-cal-date="' + event.date +
          '" data-type="' + event.type + '" data-id="' + esc(event.id) + '"' +
          (event.type === 'tv' && event.season && event.episode
            ? ' data-season="' + event.season + '" data-episode="' + event.episode + '"' : '') + '>' +
          '<span class="cal-when">' + esc(formatDate(event.date)) + '</span>' +
          (event.poster
            ? '<img class="cal-poster" src="' + esc(imgUrl(event.poster, 'w185')) + '" alt="" loading="lazy">'
            : '<span class="cal-poster cal-poster-empty" aria-hidden="true">🎬</span>') +
          '<span class="cal-what"><strong>' + esc(event.title) + '</strong><small>' + esc(event.detail) + '</small></span>' +
        '</button>').join('')
    : calendar.featured && !featuredMonth
      ? '<p class="muted">Buscando los destacados de este mes…</p>'
      : '<p class="muted">Sin estrenos este mes' + (calendar.featured ? '.' : ' en tu lista.') + '</p>';
  return '<div class="cal-week" aria-hidden="true"><span>L</span><span>M</span><span>X</span><span>J</span><span>V</span><span>S</span><span>D</span></div>' +
    '<div class="cal-grid">' + cells + '</div>' +
    '<div class="cal-list">' + list + '</div>';
}

function calendarHTML() {
  const month = calendar.month;
  const monthName = month.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  const prev = new Date(month.getFullYear(), month.getMonth() - 1, 1);
  const next = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  /* Carrusel: mes anterior, actual y siguiente en una pista. Al
     arrastrar, la pista sigue al dedo y el mes nuevo va entrando por
     el lado mientras se arrastra, no solo al soltar. */
  return '<div class="cal-head">' +
      '<button type="button" data-cal-step="-1" aria-label="Mes anterior">‹</button>' +
      '<h2>' + esc(monthName.charAt(0).toUpperCase() + monthName.slice(1)) + '</h2>' +
      '<button type="button" data-cal-step="1" aria-label="Mes siguiente">›</button>' +
      '<button type="button" data-cal-close aria-label="Cerrar el calendario">✕</button>' +
    '</div>' +
    '<div class="cal-viewport"><div class="cal-track">' +
      '<div class="cal-page" data-cal-page="-1">' + calendarPageHTML(prev) + '</div>' +
      '<div class="cal-page" data-cal-page="0">' + calendarPageHTML(month) + '</div>' +
      '<div class="cal-page" data-cal-page="1">' + calendarPageHTML(next) + '</div>' +
    '</div></div>' +
    /* Fila inferior flotante: cerrar junto a Destacados, al alcance
       del pulgar (la X de arriba se queda también). */
    '<div class="cal-actions">' +
      '<button type="button" class="cal-close-bottom" data-cal-close' +
        ' aria-label="Cerrar el calendario" title="Cerrar">✕</button>' +
      '<button type="button" class="cal-featured-toggle' + (calendar.featured ? ' on' : '') + '"' +
        ' data-cal-featured aria-pressed="' + (calendar.featured ? 'true' : 'false') + '"' +
        ' aria-label="Mostrar también los estrenos más destacados" title="Destacados">★</button>' +
    '</div>';
}

/* Estado del carrusel: arrastre en vivo y animación de asentamiento. */
let calAnimating = false;
let calDragging = false;
let calPaintPending = false;

function calTrackParts() {
  const sheet = $('#calendar-sheet');
  if (!sheet) return null;
  const viewport = sheet.querySelector('.cal-viewport');
  const track = sheet.querySelector('.cal-track');
  if (!viewport || !track) return null;
  return {
    sheet: sheet, viewport: viewport, track: track,
    prev: track.querySelector('[data-cal-page="-1"]'),
    current: track.querySelector('[data-cal-page="0"]'),
    next: track.querySelector('[data-cal-page="1"]')
  };
}

function calSetTrack(dx) {
  const parts = calTrackParts();
  if (!parts) return;
  parts.track.style.transform = 'translateX(calc(-100% + ' + dx + 'px))';
  /* La altura visible sigue al mes que entra: sin esto, un mes con
     lista más larga quedaría recortado y uno más corto dejaría hueco. */
  const width = parts.viewport.clientWidth || 1;
  const progress = Math.min(1, Math.abs(dx) / width);
  const target = dx < 0 ? parts.next : parts.prev;
  const from = parts.current ? parts.current.offsetHeight : 0;
  const to = target ? target.offsetHeight : from;
  parts.viewport.style.height = Math.round(from + (to - from) * progress) + 'px';
}

function calResetTrack() {
  const parts = calTrackParts();
  if (!parts) return;
  parts.track.style.transition = 'none';
  parts.viewport.style.transition = 'none';
  calSetTrack(0);
}

function calAnimateTo(step, done) {
  const parts = calTrackParts();
  if (!parts) { if (done) done(); return; }
  calAnimating = true;
  const width = parts.viewport.clientWidth || 0;
  parts.track.style.transition = 'transform 0.28s ease';
  parts.viewport.style.transition = 'height 0.28s ease';
  calSetTrack(step === 0 ? 0 : -step * width);
  setTimeout(() => {
    calAnimating = false;
    if (done) done();
  }, 300);
}

/* Tocar un día destaca sus tarjetas en la lista inferior y la
   desplaza hasta la primera de ese día; tocar el mismo día otra vez
   quita el destacado. Se actualiza en el sitio, sin repintar la hoja
   (repintar perdería el scroll de la lista y la altura del carrusel). */
function selectCalendarDay(dateISO) {
  calendar.selectedDay = calendar.selectedDay === dateISO ? null : dateISO;
  const parts = calTrackParts();
  const page = parts && parts.current;
  if (!page) return;
  $$('[data-cal-day]', page).forEach((dayEl) => {
    const on = dayEl.dataset.calDay === calendar.selectedDay;
    dayEl.classList.toggle('selected', on);
    dayEl.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  let first = null;
  $$('[data-cal-date]', page).forEach((eventEl) => {
    const on = Boolean(calendar.selectedDay) &&
      eventEl.dataset.calDate === calendar.selectedDay;
    eventEl.classList.toggle('day-highlight', on);
    if (on && !first) first = eventEl;
  });
  if (!first) return;
  const list = page.querySelector('.cal-list');
  if (!list) return;
  const delta = first.getBoundingClientRect().top -
    list.getBoundingClientRect().top - 4;
  list.scrollTo({ top: list.scrollTop + delta, behavior: 'smooth' });
}

function stepCalendarMonth(step) {
  if (calAnimating || calDragging) return;
  const finish = () => {
    calendar.selectedDay = null; // al cambiar de mes se limpia
    calendar.month = new Date(calendar.month.getFullYear(), calendar.month.getMonth() + step, 1);
    paintCalendar();
  };
  if (calendar.events === null || !calTrackParts()) { finish(); return; }
  calAnimateTo(step, finish);
}

function paintCalendar() {
  const box = $('#calendar-sheet');
  if (!box) return;
  if (calDragging || calAnimating) { calPaintPending = true; return; }
  calPaintPending = false;
  box.innerHTML = calendar.events === null
    ? '<div class="cal-head"><h2>Calendario de estrenos</h2>' +
      '<button type="button" data-cal-close aria-label="Cerrar el calendario">✕</button></div>' +
      loadingHTML('Buscando las fechas de tu lista…') +
      '<div class="cal-actions">' +
        '<button type="button" class="cal-close-bottom" data-cal-close' +
          ' aria-label="Cerrar el calendario" title="Cerrar">✕</button>' +
      '</div>'
    : calendarHTML();
  $$('[data-cal-step]', box).forEach((button) => button.addEventListener('click', () => {
    stepCalendarMonth(Number(button.dataset.calStep));
  }));
  $$('[data-cal-close]', box).forEach((button) => button.addEventListener('click', closeCalendar));
  /* Solo los días del mes visible: los de los meses vecinos del
     carrusel se ven al arrastrar, pero no se tocan. */
  $$('[data-cal-page="0"] [data-cal-day]', box).forEach((dayEl) =>
    dayEl.addEventListener('click', () => selectCalendarDay(dayEl.dataset.calDay)));
  $$('[data-cal-featured]', box).forEach((button) => button.addEventListener('click', () => {
    calendar.featured = !calendar.featured;
    try { localStorage.setItem('sp_cal_destacados', calendar.featured ? '1' : '0'); } catch (err) { /* sin memoria, vale para esta vez */ }
    paintCalendar();
    if (calendar.featured) ensureFeaturedEvents();
  }));
  $$('[data-cal-open]', box).forEach((button) => button.addEventListener('click', () => {
    closeCalendar();
    /* Una serie destacada no trae capítulo: se abre su ficha. Solo un
       capítulo de tu lista (con temporada y número) abre el capítulo;
       sin eso se pedía /tv/<id>/season/NaN y TMDB lo rechazaba. */
    if (button.dataset.type === 'tv' && button.dataset.season && button.dataset.episode) {
      openEpisode(button.dataset.id, button.dataset.season, button.dataset.episode);
    } else {
      openDetail(button.dataset.type === 'tv' ? 'tv' : 'movie', button.dataset.id);
    }
  }));
  if (calendar.featured && calendar.events !== null) ensureFeaturedEvents();
  calResetTrack();
  /* Con las fuentes/imágenes ya asentadas, reajustar la altura visible.
     Si hay un día seleccionado (p. ej. repintado al cargar los
     destacados), la lista vuelve a su primera tarjeta destacada. */
  requestAnimationFrame(() => {
    if (calDragging || calAnimating) return;
    calResetTrack();
    if (!calendar.selectedDay) return;
    const parts = calTrackParts();
    const page = parts && parts.current;
    const first = page && page.querySelector('.cal-event.day-highlight');
    const list = page && page.querySelector('.cal-list');
    if (first && list) {
      list.scrollTop += first.getBoundingClientRect().top -
        list.getBoundingClientRect().top - 4;
    }
  });
}

/* Con el calendario abierto, el fondo no se desplaza. Ni fijar el body
   con position:fixed (v34) ni overflow:hidden en html/body (v35-v38):
   ambas cosas dejaban en iOS los elementos fixed (barra inferior y
   boton flotante) anclados a un viewport desplazado, a mitad de
   pantalla al cerrar. El bloqueo es solo de gestos: el overlay cubre
   toda la pantalla con touch-action:none, la hoja desplaza su propio
   contenido con overscroll-behavior:contain y el touchmove que
   arrastraria el fondo se frena en el manejador de la hoja. La clase
   cal-locked queda solo como senal para deslizar.js. */
let calendarScrollY = 0;
let calendarLocked = false;

function lockBackgroundScroll() {
  if (calendarLocked) return;
  calendarLocked = true;
  calendarScrollY = getScrollY();
  const view = $('#view');
  if (view) view.style.overflow = 'hidden';
  document.documentElement.classList.add('cal-locked');
  document.body.classList.add('cal-locked');
}

function unlockBackgroundScroll() {
  /* Siempre, aunque el overlay ya esté oculto: ninguna vía de cierre
     (X, tocar fuera, abrir una ficha, cambiar de pestaña) puede dejar
     el bloqueo puesto ni estilos residuales en el body. */
  document.documentElement.classList.remove('cal-locked');
  document.body.classList.remove('cal-locked');
  document.body.style.removeProperty('position');
  document.body.style.removeProperty('top');
  document.body.style.removeProperty('left');
  document.body.style.removeProperty('right');
  document.body.style.removeProperty('width');
  const view = $('#view');
  if (view) { view.style.removeProperty('transform'); view.style.removeProperty('overflow'); }
  if (!calendarLocked) return;
  calendarLocked = false;
  /* Restaurar siempre el punto exacto donde estaba el contenido. */
  setScrollY(calendarScrollY);
}

let calendarCloseTimer = null;

async function openCalendar() {
  const overlay = $('#calendar-overlay');
  if (!overlay) return;
  if (!calendar.month) {
    const now = new Date();
    calendar.month = new Date(now.getFullYear(), now.getMonth(), 1);
  }
  /* Si estaba bajando (cierre en curso), se cancela el cierre y la
     hoja vuelve a subir desde donde esté, sin saltos. */
  if (calendarCloseTimer) { clearTimeout(calendarCloseTimer); calendarCloseTimer = null; }
  /* Sin restos del arrastre de cierre: la hoja vuelve a mandar por CSS. */
  const sheetEl = $('#calendar-sheet');
  if (sheetEl) {
    sheetEl.style.removeProperty('transform');
    sheetEl.style.removeProperty('transition');
    sheetEl.style.removeProperty('transition-duration');
  }
  overlay.style.removeProperty('background');
  overlay.style.removeProperty('transition');
  overlay.style.removeProperty('transition-duration');
  const wasClosing = overlay.classList.contains('cal-closing');
  overlay.classList.remove('cal-closing');
  if (overlay.hidden || wasClosing) lockBackgroundScroll();
  const wasHidden = overlay.hidden;
  overlay.hidden = false;
  paintCalendar();
  if (wasHidden) {
    /* Forzar que el navegador pinte la hoja abajo del todo antes de
       añadir cal-open: sin este reflow + doble frame, iOS puede
       aplicar el estado final de golpe y no se ve el movimiento. */
    overlay.classList.remove('cal-open');
    void overlay.offsetHeight;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!overlay.hidden && !overlay.classList.contains('cal-closing')) {
        overlay.classList.add('cal-open');
      }
    }));
  } else if (!overlay.classList.contains('cal-open')) {
    requestAnimationFrame(() => {
      if (!overlay.hidden && !overlay.classList.contains('cal-closing')) {
        overlay.classList.add('cal-open');
      }
    });
  }
  if (!calendar.loading) {
    calendar.loading = true;
    try {
      calendar.events = await loadCalendarEvents();
    } catch (err) {
      calendar.events = [];
      toast('No se han podido cargar las fechas.');
    }
    calendar.loading = false;
    if (!overlay.hidden) paintCalendar();
    if (calendar.featured) ensureFeaturedEvents();
  }
}

function closeCalendar() {
  const overlay = $('#calendar-overlay');
  if (!overlay || overlay.hidden || overlay.classList.contains('cal-closing')) {
    unlockBackgroundScroll();
    return;
  }
  /* Desbloquear y restaurar el scroll ya: si se abre una ficha o se
     cambia de pestaña justo después, esa navegación manda sobre el
     scroll y no debe pisarla el final de la animación. El fondo no
     se puede tocar mientras tanto porque el overlay sigue cubriendo
     la pantalla hasta que la hoja termina de bajar. */
  unlockBackgroundScroll();
  overlay.classList.add('cal-closing');
  overlay.classList.remove('cal-open'); // la hoja baja deslizándose
  const reduced = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finish = () => {
    if (calendarCloseTimer) { clearTimeout(calendarCloseTimer); calendarCloseTimer = null; }
    if (!overlay.classList.contains('cal-closing')) return; // reabierto
    overlay.classList.remove('cal-closing');
    overlay.hidden = true;
    const sheetEl = $('#calendar-sheet');
    if (sheetEl) {
      sheetEl.style.removeProperty('transform');
      sheetEl.style.removeProperty('transition');
      sheetEl.style.removeProperty('transition-duration');
    }
    overlay.style.removeProperty('background');
    overlay.style.removeProperty('transition');
    overlay.style.removeProperty('transition-duration');
  };
  const sheet = $('#calendar-sheet');
  if (sheet && !reduced) {
    sheet.addEventListener('transitionend', function onEnd(event) {
      if (event.propertyName !== 'transform') return;
      sheet.removeEventListener('transitionend', onEnd);
      finish();
    });
  }
  /* Respaldo por si transitionend no llega (hoja repintada a mitad):
     480 ms de animación + margen, y se oculta igualmente. */
  calendarCloseTimer = setTimeout(finish, reduced ? 30 : 550);
}

document.addEventListener('DOMContentLoaded', () => {
  const button = $('#calendar-button');
  if (button) button.addEventListener('click', openCalendar);
  const overlay = $('#calendar-overlay');
  if (overlay) overlay.addEventListener('click', (event) => { if (event.target === overlay) closeCalendar(); });
  /* Tocar fuera de la hoja no desplaza el fondo ni en vertical ni en
     horizontal: el overlay se come el gesto. */
  if (overlay) overlay.addEventListener('touchmove', (event) => {
    if (!event.target.closest || !event.target.closest('#calendar-sheet')) event.preventDefault();
  }, { passive: false });
  /* Cambiar de pestaña con el calendario abierto también lo cierra y
     desbloquea el fondo, por si la barra quedara alcanzable. */
  $$('.bottom-nav [data-nav]').forEach((navButton) => {
    navButton.addEventListener('click', closeCalendar);
  });

  /* Arrastrar con el dedo hacia los lados cambia de mes en vivo, como
     un carrusel: el mes actual sigue al dedo y el nuevo (siguiente si
     arrastra a la izquierda, anterior si a la derecha) va entrando
     por el lado mientras se arrastra. Al soltar, si el arrastre pasa
     de un tercio del ancho o lleva velocidad suficiente, completa la
     transición; si no, vuelve suavemente al mes actual. Solo se
     captura el gesto cuando es claramente horizontal; el vertical
     sigue siendo el scroll interno de la hoja, y tras arrastrar no
     se dispara el clic del día o la fila de debajo. */
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let lastAt = 0;
  let velocity = 0; // px/ms, con signo (horizontal)
  let velocityY = 0; // px/ms, positivo hacia abajo
  let horizontal = false;
  /* Arrastrar hacia abajo desde la parte de arriba de la hoja
     (cabecera y rejilla de días, no la lista de tarjetas) la baja
     siguiendo al dedo para cerrarla, como una hoja iOS. */
  let dismissEligible = false;
  let dismissing = false;
  let dismissOffset = 0;
  let suppressClickUntil = 0;
  /* La hoja: sin definirla aquí, registrar el gesto lanzaba un error
     y el arrastre lateral nunca quedaba activo en el iPhone. */
  const sheet = $('#calendar-sheet');
  if (!sheet) return;
  sheet.addEventListener('touchstart', (event) => {
    if (calAnimating) return;
    const touch = event.changedTouches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    lastX = touch.clientX;
    lastY = touch.clientY;
    lastAt = Date.now();
    velocity = 0;
    velocityY = 0;
    horizontal = false;
    dismissing = false;
    dismissOffset = 0;
    /* Solo desde arriba: cabecera, días de la semana y rejilla (o el
       borde superior de la hoja), nunca desde la lista de tarjetas
       —ahí manda su scroll— ni desde un botón. */
    const target = event.target;
    const inTopZone = target.closest &&
      target.closest('.cal-head, .cal-week, .cal-grid');
    /* Los días son botones, pero arrastrar desde la rejilla debe seguir
       cerrando/cambiando de mes; el clic tras arrastrar se suprime. */
    const onButton = target.closest && target.closest('button:not(.cal-day)');
    const sheetTop = sheet.getBoundingClientRect().top;
    dismissEligible = !onButton &&
      (Boolean(inTopZone) || touch.clientY - sheetTop < 24);
  }, { passive: true });
  sheet.addEventListener('touchmove', (event) => {
    if (calAnimating) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;
    /* Cierre arrastrando hacia abajo: gesto claramente vertical desde
       arriba. La hoja sigue al dedo en vivo y el fondo se aclara en
       proporción a la bajada. */
    if (!horizontal && !dismissing && dismissEligible &&
        dy > 12 && dy > Math.abs(dx) * 1.5) {
      dismissing = true;
      calDragging = true; // que no se repinte la hoja a mitad de gesto
      sheet.style.transition = 'none';
      if (overlay) overlay.style.transition = 'none';
    }
    if (dismissing) {
      event.preventDefault(); // ni scroll de la hoja ni fondo
      const now = Date.now();
      if (now > lastAt) {
        const instant = (touch.clientY - lastY) / (now - lastAt);
        velocityY = velocityY * 0.7 + instant * 0.3;
      }
      lastY = touch.clientY;
      lastAt = now;
      dismissOffset = Math.max(0, dy - 10);
      sheet.style.transform = 'translateY(' + dismissOffset + 'px)';
      if (overlay) {
        const height = sheet.offsetHeight || 1;
        const progress = Math.min(1, dismissOffset / height);
        overlay.style.background =
          'rgba(4, 7, 12, ' + (0.72 * (1 - progress)).toFixed(3) + ')';
      }
      return;
    }
    if (!horizontal && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5 &&
        calendar.events !== null && calTrackParts()) {
      horizontal = true;
      calDragging = true;
      const parts = calTrackParts();
      parts.track.style.transition = 'none';
      parts.viewport.style.transition = 'none';
    }
    if (horizontal) {
      event.preventDefault(); // que no arrastre el scroll ni el fondo
      const now = Date.now();
      if (now > lastAt) {
        const instant = (touch.clientX - lastX) / (now - lastAt);
        velocity = velocity * 0.7 + instant * 0.3;
      }
      lastX = touch.clientX;
      lastAt = now;
      const width = sheet.clientWidth || 1;
      calSetTrack(Math.max(-width, Math.min(width, dx)));
      return;
    }
    /* Dentro de la lista de estrenos manda su propio scroll vertical
       (3 tarjetas visibles y el resto desplazando); solo en sus
       extremos se frena para que no se encadene a la hoja ni al fondo. */
    const listEl = event.target.closest ? event.target.closest('.cal-list') : null;
    if (listEl) {
      const listAtTop = listEl.scrollTop <= 0;
      const listAtBottom = listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 1;
      if ((listAtTop && dy > 0) || (listAtBottom && dy < 0)) event.preventDefault();
      return;
    }
    /* En los extremos de la hoja, el gesto vertical no debe encadenarse
       al fondo: si la hoja ya no puede desplazar en ese sentido, se frena. */
    const sheetEl = event.currentTarget;
    const atTop = sheetEl.scrollTop <= 0;
    const atBottom = sheetEl.scrollTop + sheetEl.clientHeight >= sheetEl.scrollHeight - 1;
    if ((atTop && dy > 0) || (atBottom && dy < 0)) event.preventDefault();
  }, { passive: false });
  function endDrag(event, cancelled) {
    if (dismissing) {
      dismissing = false;
      dismissEligible = false;
      calDragging = false;
      suppressClickUntil = Date.now() + 400;
      if (Date.now() - lastAt > 120) velocityY = 0; // pausa antes de soltar
      const height = sheet.offsetHeight || 1;
      const progress = Math.min(1, dismissOffset / height);
      const shouldClose = !cancelled &&
        (dismissOffset > height / 4 ||
          (dismissOffset > 40 && velocityY > 0.45));
      /* Duración según lo que queda de recorrido, para que completar
         la bajada o volver a su sitio no se haga pesado. */
      const remaining = shouldClose ? 1 - progress : progress;
      const duration = Math.max(0.18, 0.48 * remaining);
      sheet.style.transition = '';
      sheet.style.transitionDuration = duration + 's';
      if (overlay) {
        overlay.style.transition = '';
        overlay.style.transitionDuration = duration + 's';
      }
      if (shouldClose) {
        closeCalendar(); // quita cal-open: el destino es abajo del todo
      }
      /* Al quitar el transform en línea, la hoja anima desde donde la
         dejó el dedo hasta su destino (abajo si cierra, su sitio si no). */
      sheet.style.removeProperty('transform');
      if (overlay) overlay.style.removeProperty('background');
      dismissOffset = 0;
      if (!shouldClose) {
        setTimeout(() => {
          sheet.style.removeProperty('transition-duration');
          if (overlay) overlay.style.removeProperty('transition-duration');
          if (calPaintPending) paintCalendar();
        }, duration * 1000 + 60);
      }
      return;
    }
    if (!horizontal) return;
    horizontal = false;
    calDragging = false;
    suppressClickUntil = Date.now() + 400;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - startX;
    const width = sheet.clientWidth || 1;
    const step = dx < 0 ? 1 : -1;
    const fastEnough = Math.abs(dx) > 40 && velocity * step < -0.45;
    if (!cancelled && (Math.abs(dx) > width / 3 || fastEnough)) {
      calAnimateTo(step, () => {
        calendar.selectedDay = null; // al cambiar de mes se limpia
        calendar.month = new Date(calendar.month.getFullYear(), calendar.month.getMonth() + step, 1);
        paintCalendar();
      });
    } else {
      calAnimateTo(0, () => { if (calPaintPending) paintCalendar(); else calResetTrack(); });
    }
  }
  sheet.addEventListener('touchend', (event) => endDrag(event, false), { passive: true });
  sheet.addEventListener('touchcancel', (event) => endDrag(event, true), { passive: true });
  sheet.addEventListener('click', (event) => {
    if (Date.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
});
