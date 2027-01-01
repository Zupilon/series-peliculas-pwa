// notas: nota de IMDb y Rotten Tomatoes para «Visto y No Visto», vía OMDb.
// Las claves viven solo como secretos de Edge Functions: OMDB_API_KEY y, si se
// quiere Rotten Tomatoes también en series, MDBLIST_API_KEY (opcional).

const ALLOWED = new Set(["https://zupilon.github.io"]);
const cache = new Map<string, { expires: number; body: string }>();
const DAY_MS = 24 * 60 * 60 * 1000;

// OMDb casi nunca trae Rotten Tomatoes en series; MDBList sí.
async function tomatoesFromMdblist(imdb: string): Promise<string> {
  const key = (Deno.env.get("MDBLIST_API_KEY") || "").trim();
  if (!key) return "";
  for (const type of ["show", "movie"]) {
    try {
      const response = await fetch(`https://api.mdblist.com/imdb/${type}/${imdb}?apikey=${encodeURIComponent(key)}`);
      if (!response.ok) continue;
      const data = await response.json();
      const found = (data.ratings || []).find((item: { source: string }) => item.source === "tomatoes");
      if (found && typeof found.value === "number" && found.value > 0) return Math.round(found.value) + "%";
      if (data.ratings) return "";
    } catch { /* se queda sin esa nota */ }
  }
  return "";
}
const hits = new Map<string, { start: number; count: number }>();

function limited(req: Request): boolean {
  const ip = (req.headers.get("x-forwarded-for") || "sin-ip").split(",")[0].trim();
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.start > 60000) {
    if (hits.size > 5000) hits.clear();
    hits.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > 60;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") || "";
  const known = ALLOWED.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type",
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin",
  };
  if (known) headers["Access-Control-Allow-Origin"] = origin;
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...headers, "Cache-Control": "no-store" } });

  if (origin && !known) return reply(403, { codigo: "origen_no_permitido" });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "GET") return reply(405, { codigo: "metodo_no_permitido" });
  if (limited(req)) return reply(429, { codigo: "limite_peticiones" });

  const params = new URL(req.url).searchParams;
  const imdb = params.get("imdb") || "";
  const season = params.get("s") || "";
  const episode = params.get("e") || "";
  if (!/^tt\d{5,10}$/.test(imdb) || !/^\d{0,4}$/.test(season) || !/^\d{0,4}$/.test(episode)) {
    return reply(400, { codigo: "datos_no_validos" });
  }
  const key = (Deno.env.get("OMDB_API_KEY") || "").trim();
  if (!key) return reply(503, { codigo: "sin_secreto" });

  const cacheKey = [imdb, season, episode].join(":");
  const fresh = { ...headers, "Cache-Control": "public, max-age=86400" };
  const cached = cache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return new Response(cached.body, { headers: fresh });

  const url = new URL("https://www.omdbapi.com/");
  url.searchParams.set("apikey", key);
  url.searchParams.set("i", imdb);
  if (season && episode) {
    url.searchParams.set("Season", season);
    url.searchParams.set("Episode", episode);
  }
  try {
    const response = await fetch(url);
    if (!response.ok) return reply(502, { codigo: response.status === 401 ? "clave_o_limite" : "omdb_error" });
    const data = await response.json();
    const value = (text: unknown) => (typeof text === "string" && text !== "N/A" ? text : "");
    const tomatoes = (data.Ratings || []).find((item: { Source: string }) => item.Source === "Rotten Tomatoes");
    let tomatoesValue = tomatoes ? value(tomatoes.Value) : "";
    if (!tomatoesValue && !(season && episode)) tomatoesValue = await tomatoesFromMdblist(imdb);
    const body = JSON.stringify({
      id: value(data.imdbID),
      imdb: value(data.imdbRating),
      votos: value(data.imdbVotes),
      tomatoes: tomatoesValue,
    });
    if (cache.size > 2000) cache.clear();
    cache.set(cacheKey, { expires: Date.now() + DAY_MS, body });
    return new Response(body, { headers: fresh });
  } catch {
    return reply(502, { codigo: "omdb_sin_conexion" });
  }
});
