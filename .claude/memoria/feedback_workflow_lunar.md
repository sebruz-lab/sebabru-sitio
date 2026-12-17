---
name: feedback-workflow-lunar
description: "Para actualizaciones de lunanueva y lunallena, hacer todo sin preguntar; cada lunacion estrena carpeta, su imagen vive en /img/lunas/ y la madre lleva una tarjeta mas en la grilla"
metadata:
  node_type: memory
  type: feedback
  originSessionId: e59449f6-991e-44dc-97c1-a1ab5e9e0a99
  modified: 2026-12-10T00:00:00.000Z
---

Cuando Seba pasa textos para una lunacion, hacer todo el trabajo de forma
autonoma y sin preguntar nada: editar, verificar y publicar.

**Why:** Es el mismo trabajo cada 15 dias y Seba lo pidio explicitamente.

**How to apply (cambio del 19/11/2026):** ya **no** se pisa
`public/lunanueva/index.html`. Cada lunacion estrena su propia carpeta
`<signo><aa>` (`/lunanueva/escorpio26/`, `/lunallena/tauro26/`), porque antes
el texto de la luna anterior se perdia y la URL no acumulaba nada. Los pasos:

1. Crear `public/lunanueva/<signo><aa>/index.html` copiando la ultima, con el
   texto nuevo. Actualizar `<title>`, `canonical`, los OG, el `datePublished`
   del `Article` y el `BreadcrumbList`. Las rutas van absolutas (`/style.css`),
   no `../`.
2. **La imagen vive en `public/img/lunas/<fase><signo>.webp`**
   (`llenageminis.jpg`, `nuevaescorpio.webp`): una por lunacion, desde el
   21/11/2026. Antes habia dos archivos genericos, `img/llena.webp` e
   `img/nueva.webp`, y cuando Seba los reemplazo por la carpeta quedaron **15
   referencias colgadas**: la home, las dos madres, las dos lunaciones y los
   `og:image` de `/links/`, `/suscribirse/` y `/baja/`. Al crear la carpeta de
   una lunacion nueva, apuntar `og:image`, el `<img>` y el `image` del JSON-LD
   a la imagen de esa lunacion, y revisar con `git grep` que no quede ninguna
   huerfana.
3. En la madre (`public/lunallena/index.html` o `lunanueva`), **dos cosas**:
   cambiar la luna destacada por la nueva (imagen, `og:image`, los dos `href`,
   el `h2`, la linea `Signo &bull; fecha &bull; titulo` y la bajada), y sumar
   **la que se publica** a la grilla de botones, como primera tarjeta, entre
   `<!-- LISTADO-LUNANUEVA:inicio -->` y la tarjeta que ya estaba (en
   `/lunallena/` la marca es `LISTADO-LUNALLENA`). El molde de la tarjeta:

   ```html
   <a href="/lunanueva/<signo><aa>/" class="signo-card" style="--tema: var(--luna-theme);">
       <h3>Sagitario</h3>
       <p style="margin: 0; font-size: 0.8rem; opacity: 0.6; text-align: center;">8/12</p>
   </a>
   ```

   **La grilla lista TODAS, incluida la de ahora** (decision de Seba del
   10/12/2026), asi que no hay que mover ninguna tarjeta de lugar: la anterior
   se queda donde esta y la nueva se agrega arriba. Antes era una
   `ul.lista-lunas` de texto que solo tenia las anteriores, y por eso se
   olvidaba: al 10/12/2026 tenia **un solo renglon** en cada madre y ni
   Sagitario ni Geminis figuraban. La clase `.lista-lunas` ya no existe.

   Dos cosas de esa tarjeta que parecen de adorno y no lo son: el hover sale de
   `--tema: var(--luna-theme)` y **no** del color del signo, porque
   `signos.css` solo define `--<signo>-primary` para nueve signos (faltan
   capricornio, acuario y piscis) y los otros tres saldrian apagados sin que se
   note; y la tarjeta va **sin glifo**, porque el `<svg><use>` de `/signos/`
   necesita un sprite de ~12 KB que las madres no cargan.

   El boton dice **signo y fecha** nada mas: el titulo tematico ("Temblar",
   "Recuperar la fe") queda en la pagina de la lunacion.

   El orden de la madre, de arriba a abajo, es: destacada, grilla, convite a la
   suscripcion y podcast (el mismo bloque `section.seccion-podcast-luna` que
   tienen las hijas, sumado el 10/12/2026). **La calculadora salio de las dos
   madres** el 10/12/2026: el titulo "Como se en que casa me cae esta luna?"
   quedaba suelto en una pagina que ahora lista todas las lunas, asi que "esta
   luna" no apuntaba a ninguna. No se perdio nada: cada hija tiene su propio
   `div data-calc-lunacion`, que es donde "esta luna" si quiere decir algo. Al
   sacarla se fue tambien el `<script type="module" src="/calc-lunacion.js">`
   de la madre, que ya no tenia nada que armar.
   `.signo-card`, `.signos-index-grid` y las clases del podcast ya vienen de
   `/signos/signos.css` y `/style.css`, que las madres cargan: **sumar una
   lunacion no pide una linea de CSS ni subir ningun `?v=`**.
4. La pagina sale de copiar la ultima del mismo tipo: las secciones de
   planetas, podcast, suscripcion y footer van literales (los textos de
   planetas son genericos de la fase, no del signo), y los `details` de casas
   llevan `aries-theme` fijo, no el tema del signo.
5. Verificar 0 comillas curvas y que el JSON-LD parsee.
6. **Publicar es `git push` a `main`**, nunca `firebase deploy` a mano: un
   deploy manual publica el sitio sin `/cartas/` y se revierte en el proximo
   push (ver [[feedback_deploy_manual_borra_cartas]]).

Si un signo repite en el mismo anio calendario, la segunda va `<signo>26-2`.

Relacionado: [[project_seo_linea_base]], [[feedback_deploy_requiere_commit]],
[[feedback_centrar_texto]].
