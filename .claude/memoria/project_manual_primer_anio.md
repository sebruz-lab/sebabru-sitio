---
name: project_manual_primer_anio
description: "El Manual de Primer Año de /escuela/manual/: sale de 32 .md en C:/dev/manual, se lee en línea (EPUB) y se baja en PDF A4 para imprimir; cambiar un texto pide rebuild y redeploy"
metadata:
  node_type: memory
  type: project
  originSessionId: 8c40496a-72a1-4a04-ac71-cbac6cac77b4
  modified: 2026-12-10T13:11:50.515Z
---

En vivo desde el 19/11/2026 en `/escuela/manual/`. **El EPUB se lee en línea y
no se baja**: el botón "Descargar EPUB" se sacó el 19/11 (decisión de Seba)
porque no funcionaba. El EPUB sigue siendo el formato en el que viaja, no algo
que la persona reciba.

**Lo que sí se baja, desde el 10/12/2026, es el PDF para imprimir.** Es otro
archivo y otro uso, así que no contradice lo de arriba: A4 con dos páginas por
hoja, 6,5 MB, 342 hojas, para imprimir a doble carilla. Lo entrega `manualPdf`
por **la misma puerta** que el EPUB — el permiso vive una sola vez en
`puedeVerManual()`, en `functions/index.js` —, así que quien puede leerlo puede
imprimirlo: sesión más al menos un curso que no esté en `MANUAL_EXCLUIDOS`, o
admin. Pedido de Seba del 10/12/2026: acceso solo a sus estudiantes, de todos
los años, y la puerta que ya existía era exactamente esa.

- El PDF se arma en `C:\dev\manual\manual-primer-anio-A4-2en1.pdf` y hay que
  **copiarlo a `functions/manual/` y redeployar `manualPdf`** cuando cambia.
  Comparar el hash después de copiar: son 6,5 MB escritos dentro de Drive y un
  PDF truncado se deploya sin error y falla al abrirse.
- Hay un **A5** armado al lado que **no se publica** (decisión del 10/12/2026).
- **El techo de respuesta de una function v1 son 10 MB** y el A4 son 6,5: si el
  manual crece y pasa de ~9 MB, hay que ir a Cloud Storage con URL firmada. Por
  lo mismo el rate limit de `manualPdf` es 10 por día y no 30 como el del EPUB.
- El paquete de deploy de functions pasó de ~2,2 a **7,45 MB**, y es para
  cualquier function que se deploye: el zip es del codebase entero.
- **La puerta protege la descarga, no el archivo**: bajado, es un PDF común y se
  puede reenviar. Marcarlo con el mail de quien lo bajó no está hecho.

## De dónde sale el texto

**32 archivos `.md` en `C:\dev\manual`**, uno por capítulo, en `signos/`,
`casas/`, `ascendente/`, `planetas/` y `aspectos/`. 206.501 palabras. Son la
fuente de verdad y se editan a mano (decisión de Seba, 20/11/2026: nada de
copias editables en otro lado, que se desfasan).

- `C:\dev\herramientas\armar_manual.py` tiene `BLOQUES` (el orden) y `md2html`.
- `C:\dev\herramientas\armar_epub.py --sitio` arma el EPUB y lo copia a
  `functions/manual/manual-primer-anio.epub`.
- `## ` es capítulo, `### ` subtítulo (lo que colapsa el índice), `#### `
  sub-subtítulo.

**Cambiar un texto NO alcanza con pushear.** Hay que correr `armar_epub.py
--sitio`, commitear el EPUB y **redeployar la function** (`firebase deploy
--only functions:manualEpub` con `FUNCTIONS_DISCOVERY_TIMEOUT=120`), porque el
archivo viaja adentro de `functions/`. El 20/11 el primer intento de deploy
falló y el segundo, idéntico, salió bien: si falla una vez, reintentar antes de
investigar.

## Las imágenes

**Se guardan sueltas en `C:\dev\manual\img\` y se nombran en el `.md`**, en su
propio párrafo (línea en blanco antes y después), empezando con `<`:

```html
<figure class="ilustracion"><img src="img/rueda.webp" alt="..."></figure>
```

`armar_epub.py` lee el archivo del disco y lo mete en el EPUB con su
media-type; la misma imagen usada dos veces entra una sola vez; si falta, el
script para y lo dice. `manual.html` la encuentra sola, porque vive al lado.
Formatos: jpg, png, webp o gif. Un svg **rompe** el build.

**Por qué el bloque tiene que empezar con `<`:** `md2html` pasa tal cual
cualquier bloque que arranque con `<`; si no, lo envuelve en `<p>` y escapa
todo.

**Lo que NO funciona:** `md2html` no entiende ninguna sintaxis markdown de
imágenes. Ni `![alt](url)` ni `![alt][ref]`. Lo que pega Google Docs
—`![][image1]` arriba y `[image1]: <data:...>` abajo— sale como **texto**: el
capítulo aparece con el base64 escrito en pantalla y ninguna imagen. Pasó el
20/11 con las palabras preliminares (390 KB de basura).

**Señal rápida:** al terminar, el script imprime cuántas imágenes encontró.

El base64 pegado adentro del `.md` también funciona (lo usa
`planetas/01c-sol.md`), pero es la forma vieja: engorda el `.md` y no se puede
abrir la imagen.

## El lector

`public/escuela/manual/`: `index.html`, `manual.js` (pide el EPUB a la
function), `lector.js` + `lector.css` (el lector), `glifos.js`.

- **Dos versiones que hay que tocar juntas:** `lector.js` lo versiona el `?v=`
  de `index.html`; `lector.css` lo versiona `VERSION`, **adentro de
  `lector.js`**. Tocar una sola deja media actualización publicada.
- El lector tiene **sus propios iconos SVG en línea** (`ICONOS`): no usa
  `/iconos.css` (ver [[reference_iconos_subset]]).
- El ancho de columna es `ANCHO_COLUMNA` (tamaño de letra × 23,1, el 70% del
  original desde el 20/11).
- El índice arranca con los subtítulos colapsados y una flechita por capítulo;
  se abre solo el capítulo que se está leyendo.
- **La tapa** (`.manual-tapa` en `index.html`) sigue siendo falsa, hecha con
  CSS, pero desde el 20/11/2026 lleva la rueda zodiacal en lugar de los glifos.
  La imagen es `public/escuela/manual/tapa.webp` (copia de
  `C:\dev\manual\img\portada.webp`): **se llama `tapa` y no `portada` porque ya
  hay un `public/img/portada.webp` distinto**, el og:image genérico del sitio.
  Viene con fondo blanco opaco, así que el blanco se saca con
  `mix-blend-mode: multiply` más `isolation: isolate` en `.manual-tapa`, para
  que la mezcla sea contra el beige y no contra los blobs del fondo.
  La **portada del EPUB** (`portada.xhtml`) sigue siendo solo texto y nadie la
  ve: `manual.js` la descarta a propósito.

**Se puede probar sin cuenta**: `puppeteer-core` vive en `functions/node_modules`
y hay Chrome instalado. Un banco local que sirva `lector.js`, `lector.css`,
`glifos.js` y el EPUB, con un `window.ManualFuente` propio, abre el lector sin
pasar por la function. Es la única forma de ver el lector sin sesión.

Relacionado: [[feedback_deploy_functions_timeout]],
[[feedback_trabajo_pesado_c_dev]], [[project_menu_escuela]].
