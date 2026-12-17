---
name: feedback-instagram-embed
description: Cómo actualizar el embed de Instagram en la página principal cuando hay un posteo nuevo
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 29296e82-cbb0-49ca-9cd5-20e18a92a14f
  modified: 2026-08-25T11:37:51.558Z
---

Cada vez que el usuario publica un posteo nuevo en Instagram, hay que actualizar el embed en `public/index.html`, sección `#instagram-section` (buscar `instagram-media`). El único cambio necesario es el atributo `data-instgrm-permalink` del `<blockquote>`, con la nueva URL del posteo.

**Por qué:** el embed en el sitio está recortado a propósito — es solo el `<blockquote class="instagram-media" data-instgrm-captioned data-instgrm-permalink="..." data-instgrm-version="14">` con un `style` inline ya adaptado al diseño (bordes, ancho 100%, sin sombra), sin todo el skeleton/placeholder interno que trae el código crudo que da Instagram al copiar el embed. Ese contenido interno lo genera dinámicamente `embed.js` en el navegador. El loader de `embed.js` ya está cargado en otra parte del mismo `index.html` (no en el bloque del blockquote), así que no hace falta agregar ningún `<script>` nuevo.

**Cómo aplicar:** cuando el usuario pegue el código de embed de un posteo nuevo, NO pegar el HTML crudo completo — solo tomar la URL del posteo (de `data-instgrm-permalink` o del link) y reemplazar el valor de `data-instgrm-permalink` en el blockquote existente de `public/index.html`. Recordar deployar con `firebase deploy --only hosting` después. Ver también [[project_deploy]].

**Actualización 2026-08-24: esto ya no hace falta hacerlo a mano.** Hay una GitHub Action (`instagram-sync.yml`) que revisa el último posteo todos los días y actualiza+deploya sola. Ver [[project_instagram_sync]]. Esta nota queda como referencia de la lógica/formato del embed por si el usuario pide un cambio manual puntual o algo falla en la automatización.
