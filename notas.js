'use strict';

/* Notas en otras webs: un icono pequeño con la nota, que abre la ficha exacta.
   IMDb y Rotten Tomatoes llegan de OMDb; las direcciones exactas, de TMDB y
   Wikidata. FilmAffinity no ofrece sus notas: solo se enlaza. */

const RATINGS_URL = 'https://vibnnllkctaawmhtnotf.supabase.co/functions/v1/notas';
const RATING_SITES = {
  imdb: ['IMDb', 'https://www.imdb.com/favicon.ico', 'IMDb'],
  tomatoes: ['Rotten Tomatoes', 'https://www.rottentomatoes.com/assets/pizza-pie/images/favicon.ico', 'RT'],
  filmaffinity: ['FilmAffinity', 'https://www.filmaffinity.com/favicon.ico', 'FA'],
  tmdb: ['TMDB', 'https://www.themoviedb.org/favicon.ico', 'TM']
};
const ratingsKnown = {}; // respuestas ya recibidas, por clave

function ratingsKey(title) {
  return [title.type, title.data.id, title.season, title.number].join(':');
}

// Pide algo una sola vez; si falla, devuelve null y se reintenta otro día.
async function ratingOnce(key, ask) {
  if (ratingsKnown[key] === undefined) {
    try { ratingsKnown[key] = await ask(); } catch (err) { return null; }
  }
  return ratingsKnown[key];
}

async function readJSONFrom(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

function askOmdb(imdb, season, number) {
  const url = RATINGS_URL + '?imdb=' + imdb + (number ? '&s=' + season + '&e=' + number : '');
  return ratingOnce('omdb:' + [imdb, season, number].join(':'), () => readJSONFrom(url, { headers: { apikey: TMDB_PROXY_KEY } }));
}

function askWikidata(external) {
  const api = 'https://www.wikidata.org/w/api.php?format=json&origin=*&action=';
  return ratingOnce('wiki:' + (external.wikidata_id || external.imdb_id), async () => {
    let entity = external.wikidata_id;
    if (!entity) {
      const found = await readJSONFrom(api + 'query&list=search&srsearch=' + encodeURIComponent('haswbstatement:P345=' + external.imdb_id));
      entity = found.query && found.query.search[0] && found.query.search[0].title;
      if (!entity) return {};
    }
    const claim = async (property) => {
      const data = await readJSONFrom(api + 'wbgetclaims&entity=' + encodeURIComponent(entity) + '&property=' + property);
      const list = ((data.claims || {})[property] || []).filter((item) => item.rank !== 'deprecated' && item.mainsnak.datavalue);
      const best = list.find((item) => item.rank === 'preferred') || list[0];
      return best ? String(best.mainsnak.datavalue.value) : '';
    };
    // Tomatómetro anotado en Wikidata (el más reciente).
    const score = async () => {
      const data = await readJSONFrom(api + 'wbgetclaims&entity=' + encodeURIComponent(entity) + '&property=P444');
      const is = (item, property, id) => ((item.qualifiers || {})[property] || []).some((one) => one.datavalue && one.datavalue.value.id === id);
      const when = (item) => (((item.qualifiers || {}).P585 || [])[0] || { datavalue: { value: { time: '' } } }).datavalue.value.time;
      const list = ((data.claims || {}).P444 || []).filter((item) => item.rank !== 'deprecated' && item.mainsnak.datavalue &&
        is(item, 'P447', 'Q105584') && (is(item, 'P459', 'Q108403393') || !(item.qualifiers || {}).P459) && /^\d{1,3}%$/.test(item.mainsnak.datavalue.value));
      list.sort((a, b) => when(b).localeCompare(when(a)));
      return list[0] ? list[0].mainsnak.datavalue.value : '';
    };
    const values = await Promise.all([claim('P1258'), claim('P480'), score().catch(() => '')]);
    return {
      score: values[2],
      tomatoes: /^[\w\-./]+$/.test(values[0]) ? values[0] : '',
      filmaffinity: /^\d+$/.test(values[1]) ? values[1] : ''
    };
  });
}

// «title»: { type, data, season, number, vote }; sin season/number es la serie o película entera.
function ratingsHTML(title) {
  const found = ratingsKnown['row:' + ratingsKey(title)] || {};
  const own = found.own || {};
  const whole = found.whole || {};
  const pages = found.pages || {};
  const external = title.data.external_ids || {};
  const imdb = found.imdb || own.id || external.imdb_id;
  const search = encodeURIComponent(itemTitle(title.data));
  const two = (value) => String(value).padStart(2, '0');
  const chapter = Boolean(title.number);

  const chip = (site, url, value, ofShow) => {
    const names = RATING_SITES[site];
    const label = names[0] + (value ? ': ' + value + (ofShow ? ' (nota de la serie)' : '') : '') + '. Abrir su ficha';
    return '<a class="rating" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" aria-label="' + esc(label) + '">' +
      '<span class="rating-icon" aria-hidden="true">' + names[2] + '<img src="' + names[1] + '" alt="" referrerpolicy="no-referrer"></span>' +
      '<strong>' + (value ? esc(value) : '↗') + '</strong>' + (value && ofShow ? '<small>serie</small>' : '') + '</a>';
  };

  return chip('imdb', imdb ? 'https://www.imdb.com/title/' + imdb + '/' : 'https://www.imdb.com/find/?q=' + search,
      (own.imdb || whole.imdb || '').replace('.', ','), chapter && !own.imdb) +
    chip('tomatoes', pages.tomatoes
      ? 'https://www.rottentomatoes.com/' + pages.tomatoes + (chapter && title.season ? '/s' + two(title.season) + '/e' + two(title.number) : '')
      : 'https://www.rottentomatoes.com/search?search=' + search,
      own.tomatoes || whole.tomatoes || found.plex || pages.score, chapter && !own.tomatoes) +
    chip('filmaffinity', pages.filmaffinity
      ? 'https://www.filmaffinity.com/es/film' + pages.filmaffinity + '.html'
      : 'https://www.filmaffinity.com/es/search.php?stext=' + search, '') +
    chip('tmdb', 'https://www.themoviedb.org/' + title.type + '/' + title.data.id +
      (chapter ? '/season/' + title.season + '/episode/' + title.number : ''),
      title.vote ? Number(title.vote).toFixed(1).replace('.', ',') : '');
}

function ratingsRowHTML(title) {
  return '<div class="ratings" data-ratings="' + esc(ratingsKey(title)) + '">' + ratingsHTML(title) + '</div>';
}

// Plex también guarda la nota de Rotten Tomatoes de lo que tienes en tu biblioteca.
async function askPlexTomatoes(title) {
  const plex = readShared(LS.plex, {});
  const match = plex.server ? findPlexMatch(title.type, title.data.id, itemTitle(title.data), itemYear(title.data)) : null;
  if (!match || match.approximate) return '';
  return ratingOnce('plex:' + match.item.ratingKey, async () => {
    const payload = await plexFetch(plex.server.uri, '/library/metadata/' + encodeURIComponent(match.item.ratingKey), plex.server.accessToken, { timeoutMs: 8000 });
    const item = plexMetadataArray(payload)[0] || {};
    const critic = (item.Rating || []).find((one) => one.type === 'critic' && /^rottentomatoes:/.test(one.image || ''));
    const value = Number(critic ? critic.value : /^rottentomatoes:/.test(item.ratingImage || '') ? item.rating : 0);
    return value > 0 && value <= 10 ? Math.round(value * 10) + '%' : '';
  });
}

async function loadRatings(title) {
  const key = ratingsKey(title);
  const external = title.data.external_ids || {};
  const row = ratingsKnown['row:' + key] = ratingsKnown['row:' + key] || {};
  const chapter = Boolean(title.number);
  const show = (name) => (value) => {
    if (!value || row[name] === value) return;
    row[name] = value;
    const box = $('#view [data-ratings="' + key + '"]');
    if (box) box.innerHTML = ratingsHTML(title);
  };
  const jobs = [];
  if (external.imdb_id) jobs.push(askOmdb(external.imdb_id).then(show('whole')));
  jobs.push(askPlexTomatoes(title).then(show('plex')));
  if (external.imdb_id || external.wikidata_id) jobs.push(askWikidata(external).then(show('pages')));
  if (chapter && title.season && external.imdb_id) jobs.push(askOmdb(external.imdb_id, title.season, title.number).then(show('own')));
  if (chapter) {
    jobs.push(ratingOnce('ids:' + key, () => tmdbFetch('/tv/' + title.data.id + '/season/' + title.season + '/episode/' + title.number + '/external_ids'))
      .then((ids) => show('imdb')(ids && ids.imdb_id)));
  }
  await Promise.all(jobs);
}

// Si una web no deja cargar su icono, queda su abreviatura.
document.addEventListener('error', (event) => {
  if (event.target.closest && event.target.closest('.rating-icon')) event.target.remove();
}, true);
