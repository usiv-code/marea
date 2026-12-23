# Marea · publicador automático de redes

Cada mañana este script:

1. Abre https://marea.usiv.cl/#hoy en un Chrome sin pantalla y lee el **parte real del día**: índice, mejor momento, avisos, oleaje, agua y luna.
2. Genera un **reel vertical** (y opcionalmente una imagen) con el diseño de Marea. Los martes, jueves y sábados genera además un **Tip de pescador** con un consejo real de la página.
3. Publica en **Instagram** (@mareausiv) con la API oficial. Una vez que vincules Instagram con la página **Marea** y actives "Compartir en Facebook", Instagram comparte cada post sola en la página de Facebook. Si prefieres publicar en Facebook por API, completa `FB_PAGE_TOKEN`.

### Vincular Instagram con la página de Facebook (una vez)

1. En Facebook, actuando como la página **Marea**, ve a **Configuración → Cuentas vinculadas → Instagram → Conectar cuenta → Conectar → Continuar** e inicia sesión con **mareausiv**.
2. En la app de Instagram, ve a **Configuración → Centro de cuentas → Compartir entre perfiles → mareausiv → Compartir en: Marea (página)** y activa **"Compartir automáticamente las publicaciones"**.

Si el parte viene incompleto, **no publica**. Así nunca se muestra un dato inventado.

## Horario confiable: `marea-reloj` (Cloudflare)

Los cron de GitHub Actions **no son puntuales**: el 30-11-2026 llegaron con unas 13 horas de atraso. Por eso la publicación la dispara el Worker **`marea-reloj`** (carpeta `reloj/`), con el reloj de Cloudflare:

- **07:00 de Chile:** pide a GitHub ejecutar *Parte diario Marea*.
- **07:30:** si `resultado-HOY.json` todavía no dice `"ok": true`, lo pide de nuevo (no duplica: el robot revisa lo ya publicado).
- Apenas arranca, el robot manda un **correo de aviso** con la hora estimada de publicación (unos 8 minutos después). Al terminar llega el correo de siempre con los enlaces.
- **Equipo recomendado:** cada media hora entre 09:00 y 23:59 revisa `equipo.json`. Si hay un post aprobado para esa hora que aún no salió, dispara *Equipo recomendado* (`equipo.yml`) con ese post. Lo intenta hasta 4 horas después de la hora del post.
- Los cron de GitHub (07:40, 08:25 y 09:05) quedan **de respaldo**. Si GitHub los entrega fuera de 06:00–12:00 (Chile), no publican: así nunca sale el parte de la mañana en la noche.

Configuración (una vez): crea un token en GitHub → Settings → Developer settings → Fine-grained tokens, solo para el repo `cfloresusiv/marea`, con el permiso **Actions: Read and write**. Guárdalo en Cloudflare → Workers → `marea-reloj` → Settings → Variables and Secrets → **Add → Secret**, con el nombre `GH_TOKEN`. Comprueba en https://marea-reloj.cflores-ing.workers.dev que diga `"tokenConfigurado": true`.

## Calendario automático de contenido

Todo sale de datos reales de marea.usiv.cl: parte del día, fichas de especies y normativa oficial que muestra la app.

| Día | Contenido |
|---|---|
| Todos los días, 07:40 | 🎬 **Reel + Historia** con el parte de pesca del día. La playa **rota cada día** por las 30 de Marea, saltando por la costa (norte, centro y sur). `PLAYA=<id>` fija una; `PLAYA=no` vuelve a la playa por defecto |
| Lunes | 🐟 **Especie de la semana**: ficha con descripción, consejo de pescador local, condiciones ideales y dónde pescarla. Rota entre las especies en temporada |
| Martes, jueves y sábado | 💡 **Tip de pescador** del día: espuma, color del agua, señuelos |
| Miércoles | ⚖️ **Pesca responsable**: talla mínima y límites de captura de la especie de la semana, con su fuente oficial |
| Lanzamientos (`LANZAMIENTOS` en `publicar-parte.mjs`) | Ese día sale además un reel especial junto al parte: 🏆 **Desafío Marea** (2 dic 2026), 🎮 **Pesca al Vuelo**, el juego de cámara en TikTok (8 dic 2026), y 📲 **Instala Marea en tu celular** (10 dic 2026). Después entran en la rotación de "Cómo usar Marea" |
| Automático | ⏰ **Aviso de temporada**: el día antes y el día en que termina una veda, por ejemplo "Mañana parte la temporada de Corvina" |

**Publicación extra a mano:** en GitHub → marea → Actions → *Parte diario Marea* → **Run workflow**, elige en *extra* `tip`, `especie`, `normativa`, `tutorial`, `desafio` (promoción del Desafío Marea), `pesca` (Pesca al Vuelo en TikTok) o `instalar` (reel animado de cómo instalar Marea en el celular). Sale solo ese contenido como reel con voz (sin repetir el parte ni la historia del día). El tutorial extra es el siguiente al que tocaba hoy.

**Reel de instalación** (`video-instalar.mjs`): usa la grabación real `videos/instalar-iphone.mp4` (contactos difuminados, sin barra de estado) dentro de un celular, con pasos, toques marcados, zoom, voz, música, la pantalla de inicio animada y el atajo de Android. Para probarlo: `node video-instalar.mjs reel.mp4`.

Se configura en `.env` o en las variables del repositorio: `TIP_DAYS`, `ESPECIE_DIAS`, `NORMATIVA_DIAS` (0 = domingo … 6 = sábado).
Si falla la lectura de especies, el parte del día igual se publica.

## Equipo recomendado (enlaces de afiliado de Mercado Libre)

`equipo.json` tiene las publicaciones de equipo por especie, con fecha y hora de Chile. `marea-reloj` dispara el flujo **Equipo recomendado** (`equipo.yml`) a la hora de cada post, y los cron de GitHub cada 15 minutos quedan de respaldo. Publica en Instagram, como carrusel, solo los posts con `"aprobado": true` (Facebook lo comparte solo). Si GitHub llega más de 4 horas tarde, no publica.

- Cada texto lleva el aviso de afiliado y los enlaces.
- La **historia con sticker de enlace** va a mano: la API de Instagram no permite stickers. Al publicar llega un correo con los enlaces y los pasos.
- Para probar sin publicar: Actions → *Equipo recomendado* → Run workflow → `modo: prueba` (deja las imágenes como artefacto). Localmente: `node equipo.mjs --texto corvina` o `node equipo.mjs --generar corvina salida`.

## Dos instalaciones sin duplicados

Puedes tenerlo instalado en **GitHub Actions y en tu servidor a la vez** (o en dos servidores). Antes de cada publicación, el programa **revisa en Instagram** lo publicado hoy:

- Si el reel o el tip de hoy ya está en el perfil, lo salta.
- Si ya hay una historia de hoy, no sube otra.

Para que no lleguen exactamente al mismo segundo, deja una a las 07:40 y la otra a las 07:55. El servidor puede llevar además `ESPERA_MAX_SEG=300`, una espera al azar de hasta 5 minutos. Así una queda como principal y la otra como respaldo: si la primera falla ese día, la segunda publica.

`--forzar` ignora este control. Úsalo solo si quieres publicar de nuevo a propósito.

## Opción A: GitHub Actions (gratis, sin servidor)

GitHub ejecuta el programa todos los días en sus computadores.

1. Crea un repositorio **público** en GitHub, por ejemplo `marea-social`, y sube **todo el contenido** de esta carpeta, incluida la carpeta oculta `.github`. **No subas `.env`.**
2. En el repositorio, ve a **Settings → Secrets and variables → Actions → New repository secret** y crea `IG_ACCESS_TOKEN` con el token.
3. Ve a **Settings → Actions → General → Workflow permissions** y elige **Read and write permissions**.
4. Ve a **Actions → Parte diario Marea → Run workflow** para la primera prueba. Esa corrida crea la rama `medios`.
5. Ve a **Settings → Pages → Source: Deploy from a branch → Branch: `medios` / `(root)` → Save**. Ahí quedan los videos e imágenes públicos para que Instagram los descargue.
6. Vuelve a ejecutar **Run workflow**. Desde ese momento corre solo cada día a las 07:40 de Chile en horario de verano.

La renovación del token no corre en GitHub, porque no puede cambiar sus propios secretos. Si el servidor lo renueva y el token cambia, actualiza el secreto `IG_ACCESS_TOKEN`. Si no, genera uno nuevo en Meta antes de 60 días.

## Reels e Historias (por defecto)

El parte diario sale como **reel vertical de 12 segundos** (1080×1920). La animación tiene cuatro escenas: "¿Sale pesca hoy?", el índice que sube, el mejor momento y las condiciones con el llamado a marea.usiv.cl. El mismo video se publica también como **Historia de Instagram**.

- El video se dibuja y graba en el mismo servidor con Chrome y ffmpeg. Es **gratis, sin marca de agua y sin cuentas externas**, y tarda unos 25 segundos.
- Necesita `ffmpeg` instalado: `sudo apt install ffmpeg`.
- Con `FORMATO=imagen` vuelve a la imagen cuadrada; con `FORMATO=ambos` publica las dos.
- Con `HISTORIAS=no` desactivas la historia diaria.
- **TikTok:** el archivo `reel-AAAA-MM-DD.mp4` queda en la carpeta pública y sirve tal cual para TikTok. Mientras la API de TikTok no esté auditada, súbelo desde la app o pídeselo a Claude.

### Historias destacadas

Instagram no permite crear destacadas por API ni desde la web, así que se arman una vez desde la app: **Perfil → Nuevo (+) → elige historias → Siguiente → Editar portada**. En la carpeta `destacadas/` hay portadas listas:

| Destacada | Portada | Qué guardar |
|---|---|---|
| 🌊 Parte del día | `parte.png` | El parte más reciente. Cambia el que guardaste cada semana |
| 🎣 Tips | `tips.png` | Tips de pescador: espuma, señuelos por color de agua, canalones |
| 📍 Playas | `playas.png` | Una historia por playa o lugar que cubre Marea |
| 📲 Cómo usar | `como-usar.png` | Capturas de la app: elegir playa, ver el mejor momento, armar salida |

### ¿Y Higgsfield u otras IA de video?

El plan gratis de Higgsfield no incluye créditos, deja marca de agua y no permite uso comercial, y su API se paga por cada generación. Por eso el reel diario se genera localmente. Si más adelante quieres clips con IA (olas, caña, atardecer) para cuentas especiales, se puede agregar como paso opcional con una API de pago.

## Opción B: tu servidor

### Requisitos

- Un servidor Linux con Node.js 18 o superior. Sirve el mismo de marea.usiv.cl.
- Una carpeta del servidor web visible en `https://marea.usiv.cl/social/`, por ejemplo `/var/www/marea/social`. Instagram descarga la imagen desde ahí.

### Instalación (una sola vez)

```bash
# 1. Copiar la carpeta marea-social al servidor, por ejemplo a /opt/marea-social
cd /opt/marea-social
npm install
npx playwright install --with-deps chromium

# 2. Configuración
cp .env.example .env
chmod 600 .env
nano .env        # pegar IG_ACCESS_TOKEN y revisar PUBLIC_DIR / PUBLIC_URL

# 3. Carpeta pública para las imágenes
sudo mkdir -p /var/www/marea/social
sudo chown $USER /var/www/marea/social
```

### Cómo obtener el token (IG_ACCESS_TOKEN)

1. Entra a developers.facebook.com → **Marea USIV** → Casos de uso → **API de Instagram** → paso **2. Genera identificadores de acceso**.
2. En la fila **mareausiv** toca **Generar identificador**, inicia sesión y copia el token.
3. Pégalo en `.env`, en `IG_ACCESS_TOKEN=`. **No lo compartas con nadie ni lo pegues en chats.**

El ID de la cuenta (`IG_USER_ID=17841475187456968`) ya viene puesto. Revisa que coincida con el número que aparece bajo *mareausiv* en ese mismo paso.

### Probar antes de activar

```bash
npm run prueba
```

Genera `salida/parte-AAAA-MM-DD.jpg` y su texto **sin publicar nada**. Revisa la imagen.

Para la primera publicación real:

```bash
npm run publicar
```

### Activar la publicación diaria (cron)

```bash
crontab -e
```

y agrega estas líneas:

```cron
CRON_TZ=America/Santiago
# Parte de pesca todos los días a las 07:55 (respaldo de GitHub Actions; si ya se publicó, no repite)
55 7 * * *  cd /opt/marea-social && ESPERA_MAX_SEG=300 /usr/bin/node publicar-parte.mjs >> publicar.log 2>&1
# Renovar el token de Instagram cada lunes (dura 60 días; así nunca vence)
15 3 * * 1  cd /opt/marea-social && /usr/bin/node publicar-parte.mjs --renovar-token >> publicar.log 2>&1
```

Si tu cron no acepta `CRON_TZ`, ajusta la hora a la del servidor. Las 07:55 de Chile en verano son las 10:55 UTC.

## Revisar que funciona

```bash
tail -n 50 /opt/marea-social/publicar.log
```

- `Instagram publicado: 1789...`: todo bien.
- `Ya estaba publicado hoy en Instagram, lo salto`: la otra instalación ya publicó. Es lo esperado.
- `ERROR Instagram: ... (#190) ...`: el token expiró o es inválido. Genera uno nuevo y pégalo en `.env`.
- `ERROR Instagram: ... media download ...`: Instagram no pudo descargar la imagen. Revisa que `https://marea.usiv.cl/social/` sea pública.
- `No encontré "MEJOR MOMENTO"`: cambió el diseño de marea.usiv.cl y hay que ajustar `parsearParte()`.

## Opciones

| Comando | Qué hace |
|---|---|
| `npm run prueba` | Genera el reel, las imágenes y los textos en `./salida`, sin publicar |
| `npm run publicar` | Genera y publica el parte de hoy, con control de duplicados |
| `node publicar-parte.mjs --generar` | Solo genera los archivos del día |
| `node publicar-parte.mjs --publicar` | Solo publica lo ya generado |
| `node publicar-parte.mjs --forzar` | Publica aunque ya se haya publicado hoy |
| `npm run renovar-token` | Renueva el token de Instagram y lo guarda en `.env` |

En `.env`, `TIP_DAYS` define qué días sale el tip (0 = domingo … 6 = sábado).

## Voz y música (reels, historias, tips y tutoriales)

Cada reel sale con **voz en off** y **música de fondo**, y la música baja sola cuando habla la voz.

- **Voz:** narración **continua y natural** con voces neuronales de Microsoft con **acento chileno**. Por defecto es `es-CL-CatalinaNeural` (mujer); para usar a Lorenzo (hombre), crea la variable `VOZ_NEURAL=es-CL-LorenzoNeural`. `VOZ_RITMO` ajusta la velocidad; por defecto es `+6%`.
  - **Recomendado:** la vía oficial de Microsoft, con **Azure Speech**, que es gratis hasta 500 mil caracteres al mes, mucho más de lo que usa Marea. En portal.azure.com, crea un recurso *Speech* con el plan *Free F0*, idealmente en la región *Brazil South*. Copia la *Key 1* al secreto `AZURE_SPEECH_KEY`. Si usaste otra región, créala como variable `AZURE_SPEECH_REGION`.
  - **Solo gratis:** el robot usa primero el servicio de lectura en voz alta de Edge (gratis, sin cuenta, mismas voces). Azure queda solo de respaldo y **debe ser plan Free F0**: con F0, al pasar el límite Azure rechaza la petición y nunca cobra. Además, `AZURE_MAX_CARACTERES` (1500 por defecto) impide enviar textos anómalos. Si todo falla, usa Piper, una voz local más robótica.
- **Guion:** sale de los datos reales del día, por ejemplo *"¿Sale pesca hoy? ¡Sí, y buena! Playa Ritoque: 76 de cien, excelente. Mejor hora: de las ocho a las diez de la noche."* Las horas se leen en palabras.
- **Música:** temas de Kevin MacLeod ([incompetech.com](https://incompetech.com)), con licencia CC BY 4.0. Cambia de tema cada día y el crédito se agrega solo al texto del post. Con `MUSICA=no` se desactiva.
- **Tips y tutoriales:** salen como **reel**, con la imagen sobre un fondo desenfocado, un zoom lento, voz y música. Con `FORMATO_POSTS=imagen` vuelven a ser fotos.
- **Historias:** usan el mismo reel con audio.

> La API de Instagram no permite usar la biblioteca de música de Instagram, porque esa música está licenciada solo dentro de la app. Por eso el audio va incrustado en el video. En TikTok, en modo borrador, puedes cambiar la música por una en tendencia antes de publicar.

## TikTok por Buffer (el que se usa)

TikTok rechazó la app propia (22 dic 2026): no acepta apps que solo publican en la cuenta de su dueño. Los reels salen por **Buffer**, solos y en público.

1. En **publish.buffer.com/settings/channels**, conecta el TikTok **@mareausiv**.
2. En **publish.buffer.com/settings/api**, crea una clave con lectura y escritura de `account`, `posts` y `assets`.
3. En GitHub → **marea → Settings → Secrets and variables → Actions**, guárdala como `BUFFER_API_KEY`.
4. **Actions → Probar TikTok por Buffer**: en `revisar` comprueba la conexión; en `publicar` publica el reel de hoy.

Sin `BUFFER_API_KEY` se usa el modo antiguo de abajo. Los videos se marcan como hechos con IA por la voz sintética (variable `TIKTOK_IA=no` para quitarlo), y los de Equipo, como contenido promocional.

## TikTok con app propia (modo antiguo)

El robot sube cada reel a TikTok con la API oficial (*Content Posting API*).

- **Modo `borrador`** (por defecto, el elegido): cada mañana el reel llega solo a la **bandeja de TikTok** de @mareausiv, con una notificación. Lo abres, pegas el texto que trae el correo del día (TikTok no deja mandar la descripción a la bandeja), le pones música en tendencia si quieres, y tocas **Publicar**.
  - Si el envío falla, el correo trae los pasos para subirlo a mano y el motivo. Los horarios de respaldo reintentan solos.
  - TikTok acepta como máximo **5 videos sin publicar** en la bandeja en 24 h. Si se juntan más, el envío falla hasta que publiques o borres los pendientes.
- **Modo `directo`**: publica solo. TikTok lo permite en **público** recién cuando **audita la app**, lo que toma unas semanas. Antes de eso, los videos quedan privados. Para activarlo, crea la variable `TIKTOK_MODO=directo` después de la auditoría.

### Configurar TikTok (una vez)

1. En **developers.tiktok.com**, entra con la cuenta de TikTok **@mareausiv** y ve a **Manage apps → Connect an app**. Nombre: *Marea USIV*.
2. Completa los datos de la app:
   - **Ícono:** el de Marea.
   - **Categoría:** *Lifestyle*.
   - **Terms of Service URL:** `https://marea.usiv.cl/terminos.html`
   - **Privacy Policy URL:** `https://marea.usiv.cl/privacidad.html`
   - **Plataforma:** *Web*, con `https://marea.usiv.cl`.
3. **Add products:**
   - **Login Kit**, con la Redirect URI `https://marea.usiv.cl/tiktok/`.
   - **Content Posting API**, con *Direct Post* activado.
   - Los scopes deben ser `user.info.basic`, `video.upload` y `video.publish`.
4. En **Sandbox**, agrega la cuenta @mareausiv como *Target user*. El modo bandeja debería funcionar en Sandbox sin enviar la app a revisión (TikTok solo excluye del Sandbox los videos públicos). Usa las credenciales del Sandbox en el paso 5.
5. Copia la **Client key** y el **Client secret**. En GitHub, ve a **marea → Settings → Secrets and variables → Actions** y créalos como `TIKTOK_CLIENT_KEY` y `TIKTOK_CLIENT_SECRET`. `GH_PAT` ya existe.
6. Abre **https://marea.usiv.cl/tiktok/**, pega la Client key, toca **Conectar con TikTok** y autoriza con @mareausiv. La página te muestra un **código**.
7. En GitHub, ve a **Actions → Conectar TikTok → Run workflow**, pega el código y ejecútalo. El código vence en 10 minutos. Así queda el secreto `TIKTOK_REFRESH_TOKEN`, que dura 1 año y se renueva solo.
8. Si TikTok rechaza el envío desde el Sandbox, ve a developers.tiktok.com → tu app → **Submit for review** pidiendo solo *Content Posting API* (subida a la bandeja), y cambia a las credenciales de producción.
9. Publicación 100 % automática (`TIKTOK_MODO=directo`): ojo, las guías de TikTok no aceptan apps que solo publican en las cuentas propias, así que la auditoría probablemente no se apruebe. Sin auditoría, los videos quedan privados.

## Correo diario automático (lo envía GitHub)

Al terminar cada publicación, GitHub manda un correo con:
- La **hora exacta** de cada publicación en Instagram. Facebook la comparte a la misma hora.
- El **texto para WhatsApp**.
- **TikTok:** el aviso de que el reel ya está en tu bandeja, con el texto para pegar. Si el envío falló, el motivo (sin pasos a mano).

No depende de ningún PC ni de otra herramienta. Se configura una vez:

1. Entra a myaccount.google.com con **mareausiv@gmail.com** y ve a **Seguridad → Verificación en 2 pasos**. Actívala si no lo está.
2. En **myaccount.google.com/apppasswords**, crea una contraseña de aplicación con el nombre *Marea GitHub*. Copia las 16 letras.
3. En GitHub, ve a **marea → Settings → Secrets and variables → Actions** y crea estos secretos:
   - `GMAIL_USER` = `mareausiv@gmail.com`
   - `GMAIL_APP_PASSWORD` = las 16 letras, sin espacios
   - `CORREO_AVISO` = el correo donde quieres recibir el aviso. Va como **secreto** para que no quede visible en el repositorio, que es público.

## Marea Educa (reels educativos nocturnos)

`educativo.mjs` genera un reel vertical animado al estilo de una infografía. Tiene rayos de luz, burbujas, un mapa de Chile con puntos que laten y tarjetas de datos que aparecen una por una, con subtítulos. Lo narra **otro narrador**, Lorenzo (`VOZ_EDUCA=es-CL-LorenzoNeural`), y lleva música.

- **Temas:** hay 14, y rotan:
  - Fauna: chungungo, pingüino de Humboldt, ballena azul, lobo marino y bosques de huiro.
  - Clima y pesca: corriente de Humboldt, El Niño, marea roja y acidificación.
  - Cómo Chile cuida el mar: vedas, tallas mínimas, áreas de manejo, áreas marinas protegidas y licencia de pesca recreativa.
- **Formatos:** rotan para que los videos no se vean iguales:
  - `completo`: portada, mapa, datos, qué puedes hacer y fuente.
  - `dato`: un "¿Sabías que…?" rápido.
  - `mezcla`: "3 datos del mar de Chile", con temas distintos en un mismo video.
  - `mapa`: el tema sobre el mapa de Chile.
  - `accion`: qué puedes hacer tú.

  Para forzar uno: `node educativo.mjs --formato mezcla`.
- **Datos:** solo se usan datos establecidos, y cada video muestra su fuente oficial (Subpesca, Sernapesca, MMA, SHOA, IPCC o UICN). No se usan cifras sin fuente.
- **Horario:** a las **20:00**, los días que indique `EDUCA_DIAS`. Por defecto son domingo, lunes, miércoles y viernes. Es un solo reel y sin historia, para no saturar la cuenta.
- **Flujo:** `.github/workflows/educativo.yml`. Lo dispara `marea-reloj` a las 20:00 y tiene un cron de respaldo. Para probarlo a mano: Actions → Marea Educa → Run workflow, con `forzar` y opcionalmente `tema`.
- **Aviso:** al publicar te llega un correo con la hora y el texto, que también sirve para TikTok.
- **Agregar temas:** se agregan en `TEMAS`, dentro de `educativo.mjs`.

## Historias destacadas del perfil

Instagram **no permite crear destacadas por API**, así que se arman en dos partes:

1. **GitHub publica las historias.** Ve a **Actions → Historias para destacadas → Run workflow** y elige `todas` o un grupo. Las historias están en `destacadas/historias/`:
   - `como-usar-1..3.mp4`: el tutorial de la app en 3 partes de menos de 60 s.
   - `instalar.mp4`
   - `tips-1..7.jpg`
   - `playas-mapa-3d.mp4`

   Para regenerarlas con la app al día, usa `node video-tutorial.mjs --historias destacadas/historias` y `node historias-destacadas.mjs destacadas/historias`.
2. **En la app de Instagram, se agrupan una vez por destacada.** Ve a **Perfil → + Nuevo**, marca las historias del grupo, toca **Siguiente**, ponle nombre y en **Editar portada** elige la imagen de `destacadas/` (`como-usar.png`, `tips.png`, `playas.png`, `parte.png`).

## Video tutorial de la app

`node video-tutorial.mjs Marea-tutorial.mp4` genera un video vertical de 1080×1920, de unos 100 segundos, con las **capturas reales y actuales** de marea.usiv.cl dentro de un celular. Recorre 12 pasos: Hoy, elegir playa, hora a hora, cómo se calcula, condiciones, agua y señuelos, dónde lanzar, mapa 3D, cómo llegar, especies, salidas e instalar. Cada paso lleva narración con la voz chilena, subtítulos y música. Vuelve a correrlo cuando la app cambie y el video queda al día.

## Facebook

Instagram comparte cada post en la página **Marea**, porque está activado "Compartir automáticamente" en el Centro de cuentas. Para publicar en Facebook directo por API, completa `FB_PAGE_TOKEN`.

## Interacciones de Instagram en el admin

El flujo **Interacciones de Instagram** (cada hora, o a mano con *Run workflow*) lee seguidores, likes y comentarios de las últimas 30 publicaciones y los envía al admin privado de la app: **https://marea.usiv.cl/admin**.

Necesita el secreto `ADMIN_KEY` en este repo (Settings → Secrets and variables → Actions), con la **misma clave** que el secreto `ADMIN_KEY` del proyecto en Cloudflare Pages. Mientras no exista, el flujo no envía nada. Alcance y vistas aparecen solo si el token tiene permiso de estadísticas (insights).
