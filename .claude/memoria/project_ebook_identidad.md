---
name: project-ebook-identidad
description: "Cómo se actualiza el ebook \"Tu identidad en el cielo\" y los 36 textos de la calculadora desde una sola fuente"
metadata:
  node_type: memory
  type: project
  originSessionId: 837c053b-03c3-42db-86a5-76f4eac6a851
  modified: 2026-11-06T15:48:49.760Z
---

El ebook de `/tu-identidad-en-el-cielo` y los 36 textos de signo de la calculadora
(`tucarta_textos`) salen de **una sola fuente**: el libro, que Seba trabaja en un
**artifact de chat de Claude**. Desde el 2026-11-03 está completo y publicado:
Introducción, La Luna, El Ascendente y El Sol, con los doce signos de cada punto.
Las 36 entradas están cargadas y publicadas en Firestore.

**Cómo llega (2026-11-06):** el artifact de chat **no se puede leer** desde Claude Code
— ni con el link `claude.ai/artifacts/invite/…`, ni aceptando la invitación, ni por el
listado: la herramienta de artifacts solo lee los publicados con ella. Hay que pedirle
a Seba que lo **exporte a `.docx` o `.md`** y pase la ruta en el disco (no pegado: el
chat trunca a 50.000 caracteres). Antes se usaba `.txt` plano, que perdía las cursivas,
los títulos, el link y la tabla, y obligaba a ubicar los títulos **contando números de
línea** — con `.docx`/`.md` eso desaparece.

**Lo único que hay que reponer a mano:** el gráfico de las casas por elemento (cuatro
ruedas SVG). Seba pidió **no volver a generarlas**: se copian literales del
`contenido.html` actual, igual que el comentario de cabecera, el `<a href="/cartas/">`
y la tabla casa→signo.

**Contrato de `ebook/contenido.html`:** fragmento HTML, una etiqueta por línea, sin
indentar. `section.capitulo[id][data-titulo][data-planeta]` → `h2` → `p` →
`h3[id]` → `h4[id][data-signo]` titulado `"<Punto> en <Signo>"`. Un `h3`/`h4` sin `id`
no entra al índice. **Conservar los ids**: viven en `localStorage` y van a Analytics.
Id de ebook → id de Firestore: sacar el `-en-` y `ascendente-` → `asc-`.
El campo `texto` de Firestore va **plano, no HTML** (`ui/interp.js:21` lo escapa).

**Why:** el `.txt` alimentaba los dos destinos de una, pero perdía demasiado; el
artifact es donde Seba realmente trabaja el libro.

**How to apply:** pedir el `.docx`/`.md` completo, regenerar las dos salidas juntas y
dejar el conversor guardado en `C:\dev\herramientas-sebabru\libro.js` (la vez anterior
fue un script de una sola vez y se perdió). Subir `VERSION` en `ebook/lector.js` y los
`?v=` de `index.html`, o queda cacheado. Borrar el archivo fuente de `public/` antes de
commitear. Ver [[feedback-videos-curso-manual]] y [[project-tucarta]].
