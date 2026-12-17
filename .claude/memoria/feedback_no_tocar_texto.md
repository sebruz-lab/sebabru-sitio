---
name: feedback-no-tocar-texto
description: "Texto de contenido del usuario: no perder acentos ni cambiar estilo, pero SÍ corregir errores de ortografía (desde 2026-11-01)"
metadata:
  node_type: memory
  type: feedback
  originSessionId: e59449f6-991e-44dc-97c1-a1ab5e9e0a99
  modified: 2026-11-01T15:53:39.601Z
---

El texto que el usuario pasa va al HTML con su redacción, puntuación de estilo, capitalización y espaciado; nunca perder acentos/tildes (á, é, í, ó, ú, ñ, ü) en el proceso.

Desde 2026-11-01 Seba pidió: "Siempre corregí los textos que te paso con errores de ortografía". Corregir ortografía real (tildes faltantes como "algun" → "algún", signos de apertura "¿", typos), sin reescribir ni cambiar el estilo o el voseo.

**Why:** Al crear la página de Libra, el Write tool borró todos los acentos ("armonia", "tENDES") y Seba se enojó: "jamás te pedí que toques nada del texto". Más tarde aclaró que sí quiere que se corrijan errores de ortografía.

**How to apply:** Copiar el texto tal cual salvo errores ortográficos evidentes, que se corrigen; mencionar brevemente qué se corrigió. Si hay dudas sobre si un carácter sobrevivió, chequear el archivo con PowerShell.
