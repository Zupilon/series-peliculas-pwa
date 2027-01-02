// tmdb-proxy: acceso central a TMDB para «Visto y No Visto».
// El token de TMDB vive solo como secreto de Edge Functions
// (TMDB_READ_ACCESS_TOKEN); nunca llega al navegador ni al repositorio.
// Solo GET, solo rutas de lectura que usa la app, CORS limitado.

const TMDB_BASE = "https://api.themoviedb.org/3";

const ALLOWED_ORIGINS = new Set([
  "https://zupilon.github.io",
]);

function corsOrigin(req: Request): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  if (ALLOWED_ORIGINS.has(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return "";
}

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type",
    "Vary": "Origin",
  };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function jsonResponse(
  origin: string | null,
  status: number,
  body: unknown,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(origin),
      ...extra,
    },
  });
}

// Rutas de lectura que la app realmente usa.
const ALLOWED_PATHS: RegExp[] = [
  /^\/configuration$/,
  /^\/trending\/(all|tv|movie)\/(day|week)$/,
  /^\/(tv|movie)\/(popular|top_rated|on_the_air|airing_today|now_playing|upcoming)$/,
  /^\/discover\/(movie|tv)$/,
  /^\/search\/(multi|tv|movie)$/,
  /^\/(tv|movie)\/\d+$/,
  /^\/(tv|movie)\/\d+\/(watch\/providers|videos|credits|recommendations|similar|external_ids)$/,
  /^\/tv\/\d+\/season\/\d+$/,
  /^\/tv\/\d+\/season\/\d+\/episode\/\d+\/external_ids$/,
  /^\/person\/\d+$/,
];

const ALLOWED_PARAMS = new Set([
  "language",
  "region",
  "query",
  "include_adult",
  "append_to_response",
  "page",
  // Discover por mes para los destacados del calendario.
  "sort_by",
  "primary_release_date.gte",
  "primary_release_date.lte",
  "first_air_date.gte",
  "first_air_date.lte",
  // Discover por categoría en Descubrir.
  "with_genres",
]);

const ALLOWED_APPEND = new Set([
  "credits",
  "recommendations",
  "similar",
  "external_ids",
  "videos",
  "watch/providers",
  "combined_credits",
]);

// Caché corta en memoria por instancia: reduce llamadas repetidas a TMDB.
const cache = new Map<string, { expires: number; status: number; body: string }>();
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 300;

// Límite sencillo por IP para frenar abuso.
const hits = new Map<string, { windowStart: number; count: number }>();
const RATE_LIMIT = 240; // peticiones por minuto e IP
const RATE_WINDOW_MS = 60 * 1000;

function rateLimited(req: Request): boolean {
  const ip = (req.headers.get("x-forwarded-for") || "sin-ip").split(",")[0].trim();
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    hits.set(ip, { windowStart: now, count: 1 });
    if (hits.size > 5000) hits.clear();
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT;
}

Deno.serve(async (req: Request) => {
  const origin = corsOrigin(req);
  if (origin === "") {
    return jsonResponse(null, 403, {
      codigo: "origen_no_permitido",
      mensaje: "Origen no permitido.",
    });
  }
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== "GET") {
    return jsonResponse(origin, 405, {
      codigo: "metodo_no_permitido",
      mensaje: "Solo se permiten peticiones GET.",
    });
  }
  if (rateLimited(req)) {
    return jsonResponse(origin, 429, {
      codigo: "limite_peticiones",
      mensaje: "Demasiadas peticiones seguidas. Espera un minuto y reinténtalo.",
    });
  }

  const url = new URL(req.url);
  // La app pasa la ruta de TMDB en ?path=/trending/all/week
  let path = url.searchParams.get("path") || "";
  if (!path.startsWith("/")) path = "/" + path;
  path = path.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";

  if (!ALLOWED_PATHS.some((re) => re.test(path))) {
    return jsonResponse(origin, 400, {
      codigo: "ruta_no_permitida",
      mensaje: "Esa ruta de TMDB no está permitida en esta app.",
    });
  }

  const token = (Deno.env.get("TMDB_READ_ACCESS_TOKEN") || "").trim();
  if (!token) {
    return jsonResponse(origin, 503, {
      codigo: "sin_secreto",
      mensaje:
        "El catálogo aún no está activado: falta configurar el acceso a TMDB en el servidor. Tu lista y tu progreso siguen disponibles.",
    });
  }

  const tmdbUrl = new URL(TMDB_BASE + path);
  let hasLanguage = false;
  for (const [key, value] of url.searchParams.entries()) {
    if (key === "path" || !ALLOWED_PARAMS.has(key)) continue;
    if (key === "query" && value.length > 200) continue;
    if (key === "page" && !/^\d{1,3}$/.test(value)) continue;
    if (key === "language" && !/^[a-z]{2}(-[A-Z]{2})?$/.test(value)) continue;
    if (key === "region" && !/^[A-Z]{2}$/.test(value)) continue;
    if (key === "sort_by" && !/^[a-z_]+\.(asc|desc)$/.test(value)) continue;
    if (key === "with_genres" && !/^\d+(,\d+)*$/.test(value)) continue;
    if (key.endsWith(".gte") || key.endsWith(".lte")) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) continue;
    }
    if (key === "include_adult") {
      tmdbUrl.searchParams.set(key, value === "true" ? "true" : "false");
      continue;
    }
    if (key === "append_to_response") {
      const parts = value.split(",").map((p) => p.trim()).filter((p) =>
        ALLOWED_APPEND.has(p)
      );
      if (parts.length) tmdbUrl.searchParams.set(key, parts.join(","));
      continue;
    }
    if (key === "language") hasLanguage = true;
    tmdbUrl.searchParams.set(key, value);
  }
  if (!hasLanguage) tmdbUrl.searchParams.set("language", "es-ES");

  const cacheKey = tmdbUrl.toString();
  const cached = cache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return new Response(cached.body, {
      status: cached.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=300",
        ...corsHeaders(origin),
      },
    });
  }

  const isV3Key = /^[a-f0-9]{32}$/i.test(token);
  const headers: Record<string, string> = { accept: "application/json" };
  if (isV3Key) {
    tmdbUrl.searchParams.set("api_key", token);
  } else {
    headers["Authorization"] = "Bearer " + token;
  }

  let response: Response;
  try {
    response = await fetch(tmdbUrl.toString(), { headers });
  } catch {
    return jsonResponse(origin, 502, {
      codigo: "tmdb_sin_conexion",
      mensaje: "No se pudo conectar con TMDB. Reinténtalo en unos segundos.",
    });
  }

  const body = await response.text();

  if (response.status === 401 || response.status === 403) {
    return jsonResponse(origin, 502, {
      codigo: "tmdb_no_autorizado",
      mensaje:
        "El acceso central a TMDB no es válido o ha caducado. Tu lista y tu progreso siguen disponibles.",
    });
  }
  if (response.status === 429) {
    return jsonResponse(origin, 429, {
      codigo: "tmdb_limite",
      mensaje: "TMDB ha limitado las peticiones por un momento. Espera unos segundos y reinténtalo.",
    });
  }

  if (response.ok) {
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(cacheKey, {
      expires: Date.now() + CACHE_TTL_MS,
      status: response.status,
      body,
    });
  }

  return new Response(body, {
    status: response.status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": response.ok ? "public, max-age=300" : "no-store",
      ...corsHeaders(origin),
    },
  });
});
