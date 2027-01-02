'use strict';

/* Ficha de un actor: foto, datos, biografía y sus series y películas.
   state.trail guarda por dónde se ha pasado para que «Volver» regrese a la
   ficha de la que se venía y no al menú. */

const people = {}; // personas ya pedidas, por id

function pushTrail() {
  state.trail.push({
    view: state.view, detail: state.detail, episode: state.episode, person: state.person,
    scroll: window.scrollY, html: $('#view').innerHTML
  });
  if (state.trail.length > 30) state.trail.shift();
}

function goBack() {
  const last = state.trail.pop();
  if (!last) { goTo(state.lastTab || 'series', true); return; }
  state.view = last.view;
  state.detail = last.detail;
  state.episode = last.episode;
  state.person = last.person;
  updateNav();
  if (last.view === 'person') paintPerson();
  else if (last.view === 'episode') paintEpisode();
  else {
    renderDetail();
    loadPlexDetailData();
  }
  window.scrollTo({ top: last.scroll });
}

async function openPerson(id) {
  const wanted = Number(id);
  if (state.view !== 'person' || state.person !== wanted) pushTrail();
  state.view = 'person';
  state.person = wanted;
  updateNav();
  if (!people[wanted]) {
    $('#view').innerHTML = loadingHTML('Cargando ficha…');
    window.scrollTo({ top: 0 });
    try {
      const data = await tmdbFetch('/person/' + wanted, { append_to_response: 'combined_credits,external_ids' });
      if (!data.biography) {
        const english = await tmdbFetch('/person/' + wanted, { language: 'en-US' }).catch(() => null);
        data.biographyEn = (english && english.biography) || '';
      }
      people[wanted] = data;
    } catch (err) {
      if (state.view === 'person' && state.person === wanted) $('#view').innerHTML = personBackHTML() + errorHTML(err.message, 'retry-person');
      return;
    }
    if (state.view !== 'person' || state.person !== wanted) return;
  }
  paintPerson();
  window.scrollTo({ top: 0 });
}

function personBackHTML() {
  return '<button class="btn secondary small-btn" type="button" data-nav-go="back">← Volver</button>';
}

function yearsBetween(from, to) {
  const a = new Date(from + 'T12:00:00');
  const b = new Date(to + 'T12:00:00');
  const before = b.getMonth() < a.getMonth() || (b.getMonth() === a.getMonth() && b.getDate() < a.getDate());
  return b.getFullYear() - a.getFullYear() - (before ? 1 : 0);
}

// Lo más conocido primero; sin entrevistas, galas ni informativos.
function personTitles(data, type) {
  const seen = {};
  return ((data.combined_credits && data.combined_credits.cast) || [])
    .filter((item) => item.media_type === type && !(item.genre_ids || []).some((genre) => genre === 10767 || genre === 10763))
    .filter((item) => !/\b(self|himself|herself)\b/i.test(item.character || ''))
    .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0))
    .filter((item) => !seen[item.id] && (seen[item.id] = true));
}

function personCardHTML(item, type) {
  return posterCardHTML(item, type).replace(/<\/button>$/,
    () => (item.character ? '<span class="poster-meta person-role">' + esc(item.character) + '</span>' : '') + '</button>');
}

function personGridHTML(title, items, type) {
  if (!items.length) return '';
  return '<section class="row-section"><h2>' + title + '</h2><div class="grid">' + items.slice(0, 12).map((item) => personCardHTML(item, type)).join('') + '</div>' +
    (items.length > 12 ? '<button class="btn secondary more-button" type="button" data-person-more="' + type + '">Ver todas (' + items.length + ')</button>' : '') +
  '</section>';
}

function paintPerson() {
  const data = people[state.person];
  const view = $('#view');
  const lines = [];
  if (data.birthday) {
    lines.push('Nacimiento: ' + formatDate(data.birthday) + (data.deathday ? '' : ' (' + yearsBetween(data.birthday, todayISO()) + ' años)'));
  }
  if (data.deathday) lines.push('Fallecimiento: ' + formatDate(data.deathday) + (data.birthday ? ' (' + yearsBetween(data.birthday, data.deathday) + ' años)' : ''));
  if (data.place_of_birth) lines.push(data.place_of_birth);
  const biography = data.biography || data.biographyEn || '';
  const imdb = data.external_ids && data.external_ids.imdb_id;
  const link = (site, url) => '<a class="rating" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" aria-label="Abrir su ficha en ' + RATING_SITES[site][0] + '">' +
    '<span class="rating-icon" aria-hidden="true">' + RATING_SITES[site][2] + '<img src="' + RATING_SITES[site][1] + '" alt="" referrerpolicy="no-referrer"></span><strong>↗</strong></a>';

  view.innerHTML = personBackHTML() +
    '<div class="person-head">' +
      (data.profile_path
        ? '<img src="' + esc(imgUrl(data.profile_path, 'w342')) + '" alt="Foto de ' + esc(data.name) + '">'
        : '<span class="poster-placeholder" aria-hidden="true">👤</span>') +
      '<div><h1>' + esc(data.name) + '</h1>' + lines.map((line) => '<p class="meta-line">' + esc(line) + '</p>').join('') +
        '<div class="ratings">' + (imdb ? link('imdb', 'https://www.imdb.com/name/' + imdb + '/') : '') + link('tmdb', 'https://www.themoviedb.org/person/' + data.id) + '</div>' +
      '</div>' +
    '</div>' +
    (biography
      ? '<h2 class="chapter-heading">Biografía</h2><p class="person-bio" id="person-bio"' + (data.biography ? '' : ' lang="en"') + '>' + esc(biography) + '</p>' +
        '<button class="text-button" type="button" id="person-bio-more" aria-expanded="false">Leer más</button>' +
        (data.biography ? '' : '<p class="small muted">Aún no está en español.</p>')
      : '') +
    personGridHTML('Series', personTitles(data, 'tv'), 'tv') +
    personGridHTML('Películas', personTitles(data, 'movie'), 'movie');

  const bio = $('#person-bio', view);
  if (bio) {
    const more = $('#person-bio-more', view);
    more.hidden = bio.scrollHeight <= bio.clientHeight + 4;
    more.addEventListener('click', () => {
      const open = bio.classList.toggle('open');
      more.textContent = open ? 'Leer menos' : 'Leer más';
      more.setAttribute('aria-expanded', String(open));
    });
  }
  $$('[data-person-more]', view).forEach((button) => {
    button.addEventListener('click', () => {
      const type = button.dataset.personMore;
      const grid = $('.grid', button.parentElement);
      button.remove();
      grid.insertAdjacentHTML('beforeend', personTitles(data, type).slice(12).map((item) => personCardHTML(item, type)).join(''));
      verifyPlexMovies();
    });
  });
  verifyPlexMovies();
}
