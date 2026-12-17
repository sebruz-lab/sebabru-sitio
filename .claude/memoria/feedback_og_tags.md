---
name: feedback_og_tags
description: El usuario quiere que todas las páginas nuevas tengan OG tags para preview en WhatsApp
metadata: 
  node_type: memory
  type: feedback
  originSessionId: b2f471ec-51c0-4f2e-8e98-04520edbbe1b
  modified: 2026-11-21T17:55:52.369Z
---

Siempre agregar meta tags Open Graph al `<head>` de cualquier página nueva del sitio.

**Why:** El usuario quiere que todas las subpáginas muestren preview con imagen al compartirlas en WhatsApp.

**How to apply:** Al crear o revisar cualquier página, verificar que tenga estos 6 tags en el `<head>`, adaptando los valores a la página:

```html
<meta property="og:type" content="website">
<meta property="og:url" content="https://sebabru.com/[ruta]/">
<meta property="og:title" content="[Título de la página] | Seba Bru Astrología">
<meta property="og:description" content="[Primer oración o frase descriptiva de la página]">
<meta property="og:image" content="https://sebabru.com/[ruta-a-imagen].webp">
<meta property="og:site_name" content="Seba Bru Astrología">
```

La URL de og:image debe ser **absoluta** (con https://sebabru.com/).  
Si no hay imagen específica para la página, usar `https://sebabru.com/img/preview.webp` como fallback (imagen genérica agregada 2026-09-16 justamente para este propósito — reemplaza al fallback anterior, `img/portada.webp`, que era la tapa del libro Luna Negra y no aplicaba bien a páginas sin relación con ese libro).

**Migrado el 21/11/2026.** Hasta ese día el fallback seguía escrito como
`img/portada.webp` en **210 páginas** y nadie lo había cambiado: compartir casi
cualquier página del sitio mostraba la placa "LUNA NEGRA — ADQUIRÍ TU EJEMPLAR".
Se pasaron todas a `preview.webp`, en `og:image` **y en `twitter:image`**, que es
la otra mitad del mismo problema y se olvida fácil.

Dos cosas que hay que mirar cuando se vuelva a tocar esto:

- **El fallback también vive en los generadores**, no solo en el HTML:
  `paginas-textos.js` (las 196 de `/carta-natal/`) y `kit-paginas.js` en
  `C:\dev\herramientas-sebabru`. Cambiar solo el HTML publicado lo deja listo
  para que la próxima regeneración lo pise.
- **`public/index.html` muestra `img/portada.webp` como `<img>` de verdad**, la
  tapa del libro en la home. Ese uso es correcto: un reemplazo a ciegas del
  nombre del archivo lo rompe. Filtrar por líneas con `og:image`/`twitter:image`.

Las páginas con imagen propia y al tema **no llevan el fallback**: cada signo con
la suya (`/signos/tauro/` → `signos/img/tauro.webp`), `/consultas/`, las
lunaciones (`nueva.webp`/`llena.webp`), las aulas de la formación abierta,
`/libros/` y la calculadora, que usa `img/tucarta.webp` (una placa de 1200×630
hecha a propósito, con la rueda y "Tu carta natal"; vive en este repo aunque la
calculadora esté en [[project_tucarta]]). Hay un `img/previewcarta.webp` suelto
—la rueda pelada de 717×716, sin texto— que Seba dejó como candidata y se
descartó por ser peor placa.

**Reforzado 2026-05-20:** El usuario lo recordó explícitamente — es una regla dura, no opcional. Agregar los 6 tags ANTES de deployar cualquier página nueva.
