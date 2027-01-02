'use strict';

/* Ficha de un capítulo. Se pasa de uno a otro con las flechas o arrastrando. */

const episodeShows = {};   // series ya pedidas, por id
const episodeCasts = {};   // reparto fijo de cada temporada, igual
const episodeSeasons = {}; // capítulos ya pedidos, por «id:temporada»

async function episodeShow(id) {
  if (state.detail && state.detail.data && state.detail.type === 'tv' && state.detail.id === id) episodeShows[id] = state.detail.data;
  if (!episodeShows[id]) episodeShows[id] = await tmdbFetch('/tv/' + id, { append_to_response: 'external_ids' });
  return episodeShows[id];
}

async function episodeList(id, season) {
  const key = id + ':' + season;
  if (!episodeSeasons[key]) {
    const data = await tmdbFetch('/tv/' + id + '/season/' + season, { append_to_response: 'credits' });
    episodeCasts[key] = (data.credits && data.credits.cast) || [];
    episodeSeasons[key] = data.episodes || [];
  }
  return episodeSeasons[key];
}

async function openEpisode(id, season, number) {
  const wanted = { id: Number(id), season: Number(season), number: Number(number) };
  rememberPlace();
  rememberTab();
  $('#view').style.minHeight = '';
  if (state.view === 'detail') {
    wanted.from = 'detail';
    wanted.scroll = window.scrollY;
  } else if (state.view === 'episode' && state.episode) {
    wanted.from = state.episode.from;
    wanted.scroll = state.episode.scroll;
  } else {
    if (SWIPE_TABS.includes(state.view)) state.lastTab = state.view;
    wanted.from = 'tab';
  }
  state.view = 'episode';
  state.episode = wanted;
  updateNav();
  const ready = episodeShows[wanted.id] && episodeSeasons[wanted.id + ':' + wanted.season];
  if (!ready) {
    $('#view').innerHTML = loadingHTML('Cargando capítulo…');
    try {
      await Promise.all([episodeShow(wanted.id), episodeList(wanted.id, wanted.season)]);
    } catch (err) {
      if (state.episode === wanted) $('#view').innerHTML = episodeBackHTML() + errorHTML(err.message, 'retry-episode');
      return;
    }
    if (state.episode !== wanted || state.view !== 'episode') return;
  }
  paintEpisode();
  window.scrollTo({ top: 0 });
}

function leaveEpisode() {
  const episode = state.episode;
  const detail = state.detail;
  state.episode = null;
  if (!episode || episode.from !== 'detail' || !detail || !detail.data || detail.id !== episode.id) {
    goTo(state.lastTab || 'series', true);
    return;
  }
  state.view = 'detail';
  updateNav();
  renderDetail();
  loadPlexDetailData();
  if (detail.season !== episode.season) loadSeason(episode.season);
  window.scrollTo({ top: episode.scroll || 0 });
}

// Qué capítulo va antes (-1) o después (1), también al cambiar de temporada.
function episodeNeighbour(direction) {
  const now = state.episode;
  const show = now && episodeShows[now.id];
  const list = now && episodeSeasons[now.id + ':' + now.season];
  if (!show || !list) return null;
  const next = list[list.findIndex((item) => item.episode_number === now.number) + direction];
  const index = list.findIndex((item) => item.episode_number === now.number);
  if (index >= 0 && next) return { season: now.season, number: next.episode_number };
  if (!now.season) return null;
  const seasons = (show.seasons || []).filter((item) => item.season_number > 0 && item.episode_count > 0)
    .map((item) => item.season_number).sort((a, b) => a - b);
  const season = seasons[seasons.indexOf(now.season) + direction];
  if (!seasons.includes(now.season) || !season) return null;
  const other = episodeSeasons[now.id + ':' + season];
  if (other && !other.length) return null;
  const edge = other && other[direction > 0 ? 0 : other.length - 1];
  return { season: season, number: edge ? edge.episode_number : 0 };
}

async function stepEpisode(direction) {
  const now = state.episode;
  const target = episodeNeighbour(direction);
  if (!target) return;
  if (!target.number) { // primera vez que se entra en esa temporada
    $('#view').innerHTML = loadingHTML('Cargando capítulo…');
    try {
      const list = await episodeList(now.id, target.season);
      if (state.episode !== now) return;
      const edge = list[direction > 0 ? 0 : list.length - 1];
      if (!edge) { paintEpisode(); toast('Esa temporada aún no tiene capítulos.'); return; }
      target.number = edge.episode_number;
    } catch (err) {
      if (state.episode === now) { paintEpisode(); toast(err.message); }
      return;
    }
  }
  openEpisode(now.id, target.season, target.number);
}

/* ---------------- Pantalla ---------------- */

function episodeBackHTML() {
  return '<button class="btn secondary small-btn" type="button" data-action="episode-back">← Volver</button>';
}

function episodeHTML(id, season, number) {
  const show = episodeShows[id];
  const list = episodeSeasons[id + ':' + season] || [];
  const episode = list.find((item) => item.episode_number === number);
  if (!show || !episode) return episodeBackHTML() + '<div class="empty">Este capítulo todavía no está en el catálogo.</div>';
  const title = itemTitle(show);
  const image = episode.still_path || show.backdrop_path;
  const poster = imgUrl(show.poster_path, 'w185');
  const soon = !episode.air_date || episode.air_date > todayISO();
  const watched = isEpisodeWatched(id, season, number);
  const crew = (job) => (episode.crew || []).filter((person) => person.job === job).map((person) => person.name).slice(0, 3).join(', ');
  const director = crew('Director');
  const writer = crew('Writer');
  return episodeBackHTML() +
    '<div class="chapter-image">' +
      (image ? '<img src="' + esc(imgUrl(image, 'w780')) + '" alt="">' : '<span class="poster-placeholder" aria-hidden="true">▶</span>') +
      plexEpisodeBadgeHTML(id, title, itemYear(show), season, number) +
    '</div>' +
    '<button class="chapter-show" type="button" data-open-detail data-type="tv" data-id="' + id + '" data-season="' + season + '">' +
      (poster ? '<img src="' + esc(poster) + '" alt="">' : '<span class="poster-placeholder" aria-hidden="true">🎬</span>') +
      '<span><strong>' + esc(title) + '</strong><small>Ver la serie ›</small></span>' +
    '</button>' +
    '<div class="chapter-nav">' +
      '<button type="button" data-episode-step="-1" aria-label="Capítulo anterior">‹</button>' +
      '<span>' + (season ? 'Temporada ' + season : 'Especiales') + ' · Capítulo ' + number + '</span>' +
      '<button type="button" data-episode-step="1" aria-label="Capítulo siguiente">›</button>' +
    '</div>' +
    (soon
      ? '<p class="chapter-soon">' + (episode.air_date ? esc(airText(episode.air_date)) : 'Sin fecha de estreno') + '</p>'
      : '<button class="btn chapter-watched' + (watched ? ' on' : '') + '" type="button" id="chapter-watched" aria-pressed="' + watched + '">' +
          (watched ? '✓ Visto' : 'Marcar como visto') + '</button>' +
        '<p class="seen-date" id="chapter-seen">' + esc(chapterSeen(show, season, number)) + '</p>') +
    '<h1 class="chapter-title">' + esc(episode.name || 'Capítulo ' + number) + '</h1>' +
    '<p class="poster-meta">' + esc([episode.air_date ? formatDate(episode.air_date) : '', episode.runtime ? episode.runtime + ' min' : ''].filter(Boolean).join(' · ')) + '</p>' +
    ratingsRowHTML(episodeTitleInfo(show, episode)) +
    '<h2 class="chapter-heading">Sinopsis</h2><div id="chapter-overview">' + overviewHTML(episode) + '</div>' +
    (director ? '<p class="chapter-line"><strong>Dirección:</strong> ' + esc(director) + '</p>' : '') +
    (writer ? '<p class="chapter-line"><strong>Guion:</strong> ' + esc(writer) + '</p>' : '') +
    castHTML((episodeCasts[id + ':' + season] || []).concat(episode.guest_stars || []));
}

// El botón ya dice «Visto»: debajo solo hace falta la fecha.
function chapterSeen(show, season, number) {
  const text = episodeSeenText(show.id, itemTitle(show), itemYear(show), season, number);
  return text === 'Visto' ? '' : text;
}

function episodeTitleInfo(show, episode) {
  return { type: 'tv', data: show, season: episode.season_number, number: episode.episode_number, vote: episode.vote_average };
}

function overviewHTML(episode) {
  if (episode.overview) return '<p class="chapter-overview">' + esc(episode.overview) + '</p>';
  if (episode.overviewEn) {
    return '<p class="chapter-overview" lang="en">' + esc(episode.overviewEn) + '</p><p class="small muted">Aún no está en español.</p>';
  }
  return '<p class="muted">' + (episode.overviewEn === undefined ? 'Buscando la sinopsis…' : 'Este capítulo aún no tiene sinopsis.') + '</p>';
}

// Si falta la sinopsis en español, se busca la inglesa (una vez por temporada).
async function loadEnglishOverview(now) {
  const list = episodeSeasons[now.id + ':' + now.season] || [];
  const episode = list.find((item) => item.episode_number === now.number);
  if (!episode || episode.overview) return;
  if (episode.overviewEn === undefined) {
    let english = [];
    let failed = false;
    try {
      english = (await tmdbFetch('/tv/' + now.id + '/season/' + now.season, { language: 'en-US' })).episodes || [];
    } catch (err) { failed = true; }
    if (!failed) {
      list.forEach((item) => {
        const match = english.find((other) => other.episode_number === item.episode_number);
        item.overviewEn = (match && match.overview) || '';
      });
    }
    const box = $('#chapter-overview');
    if (!box || state.episode !== now) return;
    box.innerHTML = failed ? '<p class="muted">No se ha podido cargar la sinopsis.</p>' : overviewHTML(episode);
  }
}

function paintEpisode() {
  const now = state.episode;
  const view = $('#view');
  view.innerHTML = episodeHTML(now.id, now.season, now.number);
  $$('[data-episode-step]', view).forEach((button) => {
    const direction = Number(button.dataset.episodeStep);
    button.disabled = !episodeNeighbour(direction);
    button.addEventListener('click', () => stepEpisode(direction));
  });
  const watchedButton = $('#chapter-watched', view);
  if (watchedButton) watchedButton.addEventListener('click', toggleChapterWatched);
  loadEnglishOverview(now);
  const episode = (episodeSeasons[now.id + ':' + now.season] || []).find((item) => item.episode_number === now.number);
  if (episode) loadRatings(episodeTitleInfo(episodeShows[now.id], episode));
  preloadNeighbours(now);
  refreshEpisodeBadge(now);
}

// La temporada de al lado se pide antes de que haga falta.
async function preloadNeighbours(now) {
  for (const direction of [-1, 1]) {
    const target = episodeNeighbour(direction);
    if (target && !target.number) await episodeList(now.id, target.season).catch(() => {});
    if (state.episode !== now) return;
  }
}

async function refreshEpisodeBadge(now) {
  const show = episodeShows[now.id];
  const item = { id: now.id, title: itemTitle(show), year: itemYear(show), season: now.season, episode: now.number };
  const changed = await refreshPlexEpisodes([item]);
  const box = $('.chapter-image');
  if (!changed || state.episode !== now || state.view !== 'episode' || !box) return;
  const seen = $('#chapter-seen');
  if (seen) seen.textContent = chapterSeen(show, now.season, now.number);
  const old = $('.badge', box);
  if (old) old.remove();
  box.insertAdjacentHTML('beforeend', plexEpisodeBadgeHTML(item.id, item.title, item.year, item.season, item.episode));
}

async function toggleChapterWatched() {
  const now = state.episode;
  const show = episodeShows[now.id];
  const watched = !isEpisodeWatched(now.id, now.season, now.number);
  setEpisodeWatched(now.id, now.season, now.number, watched);
  if (watched) {
    const entry = getLibraryEntry('tv', now.id);
    if (!entry || entry.status === 'want') upsertLibraryEntry('tv', show, { status: 'watching' });
  }
  const button = $('#chapter-watched');
  button.classList.toggle('on', watched);
  button.setAttribute('aria-pressed', String(watched));
  button.textContent = watched ? '✓ Visto' : 'Marcar como visto';
  $('#chapter-seen').textContent = chapterSeen(show, now.season, now.number);
  await writeBackNextToPlex({ id: now.id, title: itemTitle(show), season: now.season, episode: now.number }, watched);
}
