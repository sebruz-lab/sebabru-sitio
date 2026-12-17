---
name: Deploy del sitio
description: Cómo deployar el sitio sebabru.com a Firebase Hosting, y el pipeline automático en GitHub Actions
type: project
originSessionId: e59449f6-991e-44dc-97c1-a1ab5e9e0a99
modified: 2026-11-04T10:37:58.348Z
---
Firebase project: `sebabru-e5563`
Directorio raíz: `g:\Mi unidad\Seba Bru\SITIO`
Sitio estático en Firebase Hosting con Cloud Functions.

**Desde 2026-08-24 el proyecto tiene git y CI/CD** (ver [[reference_github_repo]] y [[project_instagram_sync]]): cualquier push a `main` en GitHub dispara un deploy automático a Firebase Hosting vía `.github/workflows/firebase-hosting-merge.yml`. Para cambios chicos/urgentes sigue siendo válido deployar directo desde la terminal local con los comandos de abajo (más rápido que esperar un commit+push+Action), pero conviene después reflejar el cambio en git para que no quede desincronizado.

**Comandos (correr desde el directorio raíz):**

```bash
# Solo el sitio (HTML, CSS, JS, imágenes)
firebase deploy --only hosting

# Solo las Cloud Functions
firebase deploy --only functions

# Una función específica
firebase deploy --only functions:activarInvitacion

# Todo junto
firebase deploy --only hosting,functions
```

**Cache busting — importante:**
Cuando se modifica `style.css` o `script.js`, hay que incrementar el número de versión en `public/index.html` antes de deployar:

```html
<!-- Buscar estas dos líneas y cambiar v=N → v=N+1 -->
<link rel="preload" href="style.css?v=2" ...>
<script src="script.js?v=2" defer></script>
```

**Trampa: `functions/functions.yaml` pisa el deploy de Cloud Functions (encontrado 2026-09-10).**
Había un `functions/functions.yaml` (manifiesto estático estilo Firebase Extension, `specVersion: v1alpha1`, de mayo) que Firebase CLI usaba como plan de deploy fijo en vez de leer `index.js`. Con ese archivo presente, cualquier función nueva agregada a `index.js` se sube igual (sin error) pero **nunca se crea en Cloud Functions** — solo se actualizan las que ya estaban listadas en el YAML. Se borró el archivo; si vuelve a aparecer (p. ej. si algo lo regenera), hay que borrarlo de nuevo. Después de deployar funciones nuevas, conviene confirmar con `firebase functions:list` que la función nueva realmente aparece — no alcanza con que el deploy diga "Deploy complete".

**Trampa: `npm install` en `functions/` es lento/inestable porque la carpeta está sincronizada con Google Drive.** Instalar ahí puede fallar (`TAR_ENTRY_ERROR`, `EBADSIZE`, `EINTEGRITY`) o dejar `node_modules` corrupto (ej. `firebase-functions` quedó en 4.9.0 en vez del `^5.1.0` de `package.json`, sin avisar). Si falla: instalar en una carpeta fuera de "Mi unidad" (ej. una temp) con `npm ci` y copiar el `node_modules` resultante a `functions/node_modules`. Señal de que algo anda mal: cargar `functions/index.js` con `node -e "require('./index.js')"` tarda de más — de hecho, aunque el install esté sano, requerir el código desde esa ruta sincronizada tarda ~14s (vs. instantáneo fuera de Drive), lo que hace que el deploy de Cloud Functions falle con "Timeout after 10000" al analizar el código. Fix: correr antes `node -e "require('./index.js')"` desde `functions/` (calienta la caché de Drive) y deployar con `FUNCTIONS_DISCOVERY_TIMEOUT=120 firebase deploy --only functions:nombre` (el valor es en **segundos**: firebase-tools lo multiplica por 1000).

**Hosting: no deployar desde la compu.** Ver [[feedback-deploy-requiere-commit]] y [[project-tucarta]]: el deploy de hosting lo hace el push (el Action baja la calculadora a `public/cartas/`); un `firebase deploy --only hosting` local publica sin `/cartas/`.
Ahora existe `functions/package-lock.json` (antes no estaba) — conviene commitear ese archivo para que no se repita el desfasaje de versión.

**Archivos que cambian de contenido sin cambiar de nombre (24/11/2026).** `firebase.json` cachea todas las imágenes 30 días (`max-age=2592000`), y eso congela cualquier archivo que se reescriba bajo el mismo nombre: el sync de miniaturas del podcast corría bien, el deploy salía, y quien ya había entrado seguía viendo la miniatura del episodio anterior por hasta 30 días. La regla `/img/@(kit-youtube|kit-spotify).jpg` les da 10 min de navegador y 1 h de CDN con `stale-while-revalidate`; el resto del sitio mantiene los 30 días. **En Firebase gana la última regla de `headers` que coincide**, así que una excepción va SIEMPRE después de la general — verificado en vivo contra `/cartas/sw.js`, que usa el mismo mecanismo. Si aparece otro archivo así, la excepción es de cuatro líneas; la alternativa (versionar el nombre, como hace la grilla de Instagram con el código de cada posteo) sirve cuando el nombre está escrito en pocas páginas, no en doce.
