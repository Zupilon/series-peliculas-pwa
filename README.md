<img src="icons/icon.svg" alt="Logo de Visto y No Visto" width="96">

# Visto y No Visto — PWA

App de series y películas (PWA) en español: descubre qué ver con datos de
[TMDB](https://www.themoviedb.org), sigue tu progreso por episodios, guarda tu
lista y conecta tu propio servidor [Plex](https://www.plex.tv) para ver qué ya
tienes en casa.

Diseño oscuro azulado casi negro con acento amarillo tipo Plex, pensado primero
para iPhone y usable también en escritorio. Sin paso de compilación: HTML, CSS
y JavaScript vanilla que cualquier alojamiento estático sirve tal cual.

**Versión actual: v52** (visible en Ajustes).

## Funciones

- **Series**: tus próximos capítulos (el siguiente episodio de cada serie en
  estado «Viendo», marcable como visto desde ahí, y los que están por
  estrenar), «Seguir viendo» de Plex y todas tus series por estado.
- **Películas**: las que quieres ver, «Seguir viendo» de Plex y tus películas.
- **Descubrir**: directamente los destacados de la semana y
  luego tendencias, populares, en emisión, en cartelera, próximos estrenos
  y mejor valoradas. Calendario, buscar y filtro van agrupados en un
  solo botón flotante abajo a la derecha que, al pulsarlo, los despliega
  en vertical; el filtro (categoría y Todo/Series/Películas) abre su
  panel flotante y se marca si hay un filtro activo.
  En los destacados de la semana, el + guarda en «Quiero verla» y la papelera
  descarta el título para que no vuelva a salir en destacados; en ambos casos
  desaparece al momento y otra recomendación ocupa su lugar, manteniendo
  siempre el mismo número de destacados. Los descartados se
  sincronizan con la cuenta. La búsqueda se abre desde el grupo flotante
  como barra flotante sobre el
  contenido; se cierra con la ✕ o tocando fuera sin perder la búsqueda,
  y la pastilla con el texto buscado vuelve a los destacados.
- **Calendario de estrenos**: botón flotante (no se muestra en Ajustes ni en
  la pantalla de acceso) que abre un calendario mensual
  con el próximo capítulo de las series de tu lista y el estreno de las
  películas que quieres ver. Con el botón flotante «Destacados» del
  calendario activado se suman los estrenos más destacados de TMDB de
  ese mes, marcados como tales; sin activar, solo los de tu lista. Cada estreno lleva su cartel pequeño,
  se cambia de mes con las flechas o arrastrando el dedo hacia los lados
  (el mes nuevo va entrando mientras se arrastra, como un carrusel), y
  con el calendario abierto el fondo queda bloqueado. La hoja entra
  deslizándose desde abajo al abrir y baja igual al cerrar; también se
  cierra arrastrándola hacia abajo desde su parte de arriba. Los
  destacados se filtran a estrenos con póster, título traducido y
  sinopsis en español. Al tocar un día de la rejilla, sus tarjetas de
  la lista inferior quedan destacadas en amarillo y la lista se
  desplaza hasta la primera de ese día; tocar el mismo día otra vez
  quita el destacado.
- **Ficha de serie**: sinopsis recogida con flechita para desplegarla, géneros, estado, cadena, fechas, próximo y
  último episodio, reparto, tráiler de YouTube, recomendaciones, dónde verla
  en España, temporadas y episodios marcables con progreso.
- **Ficha de película**: sinopsis recogida con flechita para desplegarla, duración, reparto, tráiler,
  recomendaciones, dónde verla en España y marcar vista.
- **Estados** «Quiero verla», «Viendo» y «Vista», favoritas y progreso de
  episodios. Exportar/importar copia en JSON.
- **Plex**: conexión con código en plex.tv/link o manual con URL y token,
  distintivo «EN TU PLEX» (en la ficha, solo el icono PLEX, sin textos de
  servidor ni archivo), importar vistos desde Plex y, si lo activas, marcar
  también en Plex lo que marques en la app.
- **Actualizaciones**: botón «Buscar actualización» en Ajustes; avisa solo si
  la versión publicada es más nueva y actualizar no borra tus datos.

## Publicación

La app está publicada con GitHub Pages, desde la rama `main`, en
<https://zupilon.github.io/series-peliculas-pwa/>. El código no contiene
ningún secreto.

### Activar GitHub Pages (solo si el repo se hace público)

1. En GitHub, abre el repositorio `Zupilon/series-peliculas-pwa`.
2. Si sigue privado: **Settings → General → Danger Zone → Change visibility**
   y hazlo público.
3. Ve a **Settings → Pages**.
4. En «Build and deployment», elige **Deploy from a branch**.
5. Rama: **main**, carpeta: **/ (root)**. Guarda.
6. En unos minutos la app quedará en
   <https://zupilon.github.io/series-peliculas-pwa/>

Cada vez que se suba una versión nueva hay que subir también el número de
versión en `app.js` (`APP_VERSION`), `version.json` y la caché de `sw.js`
(`series-peliculas-pwa-vN`), y el `?v=N` de los archivos en `index.html` y
`sw.js`, para que los móviles detecten la actualización.

## Instalar en iPhone

1. Abre la URL de la app en **Safari**.
2. Toca **Compartir** → **Añadir a pantalla de inicio**.
3. La app se abrirá a pantalla completa, como una app más.

En Android/Chrome: menú ⋮ → «Instalar aplicación» o «Añadir a pantalla de
inicio».

## Cuentas (Supabase)

La app pide iniciar sesión o registrarse con correo o con Google.
Configuración del proyecto `seriesapp`, en **Authentication**:

- **URL Configuration**: Site URL y Redirect URL
  `https://zupilon.github.io/series-peliculas-pwa/`
- **Providers → Google**: activado, con el ID de cliente y el secreto de Google
  Cloud. En Google Cloud, las URI de redireccionamiento autorizadas son
  `https://zupilon.github.io/series-peliculas-pwa/` (la que usa la app, para
  que Google enseñe esa dirección) y
  `https://vibnnllkctaawmhtnotf.supabase.co/auth/v1/callback`

Si Google no está activado en Supabase, el botón lo avisa y se puede entrar
con correo. La clave de `cuenta.js` es la pública; la `service_role` y el
secreto de Google **nunca** van en este repositorio.

## Catálogo TMDB (sin token por usuario)

El catálogo funciona directamente para cualquiera, sin pegar ningún token.
Las llamadas a TMDB pasan por la Edge Function `tmdb-proxy` del proyecto
Supabase `seriesapp` (código en `supabase/functions/tmdb-proxy/`), que guarda
el token de TMDB como secreto del servidor (`TMDB_READ_ACCESS_TOKEN`, creado
en Supabase → Edge Functions → Secrets) y solo permite rutas de lectura.
El token nunca llega al navegador ni está en este repositorio. La app es
gratuita y sin ingresos; si algún día generara ingresos haría falta la
licencia comercial de TMDB.

## Conectar Plex (opcional)

Necesitas tu propio **Plex Media Server** (por ejemplo en un NAS o un PC) con
la sesión iniciada. Consultar tu biblioteca no necesita Plex Pass.

- **Método recomendado**: en **Ajustes → Plex**, pulsa «Conectar con Plex»,
  abre [plex.tv/link](https://plex.tv/link) con tu cuenta y escribe el código
  que muestra la app. Si tienes varios servidores, elige el tuyo; la app
  prueba primero la conexión local segura (plex.direct).
- **Método manual avanzado**: URL de tu servidor (ejemplo:
  `http://192.168.1.130:32400`) y tu `X-Plex-Token`. Ojo: si la app se sirve
  por HTTPS y tu servidor responde por HTTP en una IP local, el navegador
  puede bloquear la llamada (contenido mixto). En ese caso usa el método con
  código o entra estando en casa o conectado por tu VPN. **No abras el puerto
  32400 a internet.**

Al conectar, elige qué bibliotecas de series y películas sincronizar. La app
empareja tu biblioteca con TMDB por identificador; si una coincidencia es solo
por título y año, la marca como aproximada y nunca escribe nada en Plex en ese
caso.

Interruptores en Ajustes:

- **Importar vistos desde Plex** (activado): al sincronizar, suma a tu
  progreso lo visto en Plex, sin borrar vistos que tengas solo en la app.
- **Marcar también en Plex** (desactivado): lo que marques como visto en la
  app se marca también en tu Plex.

Con la app abierta, sincroniza sola con Plex cada hora si hace más de una
hora de la última sincronización (silenciosa: si no llega al servidor, no
avisa y reintenta más tarde). Si la dirección guardada no responde —por
ejemplo, fuera de casa la local no llega—, prueba las demás direcciones de
tu servidor (remota y relay de Plex) y se queda con la que funcione, así
que fuera de casa sincroniza si tu servidor tiene el acceso remoto o el
relay activado, sin abrir puertos.

Los tokens de Plex se guardan en tu navegador y, cifrados, en tu cuenta; las llamadas van
directas de tu navegador a tu servidor. «Desconectar Plex» borra tokens y
caché local sin tocar tu lista.

## Dónde viven tus datos

- **Mi lista, favoritas y progreso**: en tu cuenta (Supabase, tabla
  `series_user_data`, con RLS: cada usuario solo ve lo suyo) y una copia en el
  navegador para usar la app sin conexión. Si cambias algo en dos dispositivos,
  gana el cambio más reciente de cada título o episodio. También puedes
  **Exportar/Importar copia JSON** en Ajustes. La copia no incluye tokens.
- **Enlace con Plex**: en tu navegador y, si está activado «Recordar Plex en mi
  cuenta», cifrado en Supabase Vault (tabla `series_plex_links` y funciones
  `*_plex_link`). Nunca en este repositorio.
- **Token de TMDB**: secreto del servidor en Supabase, nunca en el navegador ni en este repositorio.
- **Caché de Plex**: copia local de los títulos de tu biblioteca para pintar
  distintivos sin llamar a tu servidor en cada pantalla.

## Archivos

| Archivo | Qué es |
|---|---|
| `index.html` | Estructura de la app |
| `styles.css` | Diseño oscuro con acento amarillo, safe-areas de iPhone |
| `app.js` | Toda la lógica: TMDB, Plex, lista, progreso, ajustes |
| `supabase-series.sql` | Tabla y permisos de la base de datos |
| `privacidad.html` | Política de privacidad |
| `vistas.js` | Pantallas Series, Películas y Descubrir |
| `capitulo.js` | Ficha de cada capítulo |
| `persona.js` | Ficha de cada actor |
| `notas.js` | Iconos con la nota y enlace a IMDb, Rotten Tomatoes, FilmAffinity y TMDB |
| `supabase/functions/notas.ts` | Función «notas»: IMDb y Rotten Tomatoes vía OMDb (secreto `OMDB_API_KEY`) |
| `vistos.js` | Lo ya visto, encima de lo pendiente, en Series y Películas |
| `proximos.js` | Próximos capítulos de Inicio |
| `plex-cuenta.js` | Recordar el enlace con Plex en la cuenta |
| `deslizar.js` | Cambiar de menú deslizando y proteger el gesto «atrás» |
| `cuenta.js` | Inicio de sesión, registro, Google y sincronización |
| `supabase/functions/tmdb-proxy/` | Función central que consulta TMDB con el token en secreto |
| `manifest.webmanifest` | Manifiesto PWA instalable |
| `sw.js` | Service worker con caché versionada |
| `version.json` | Versión publicada, para detectar actualizaciones |
| `icons/` | Logo de la app en SVG y PNG (PWA, Android e iPhone) |

## Atribuciones

- Datos e imágenes de series y películas: [TMDB](https://www.themoviedb.org).
  This product uses the TMDB API but is not endorsed or certified by TMDB.
- Disponibilidad en plataformas de streaming en España: **JustWatch**, a
  través de TMDB.
- La conexión con Plex usa la API de tu propio Plex Media Server. Plex es una
  marca de Plex, Inc.; esta app no está afiliada a Plex.
