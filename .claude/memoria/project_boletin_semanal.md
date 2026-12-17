---
name: project_boletin_semanal
description: Cuando la semana tiene más que el Kit, el mail es un boletín de contenidos con secciones, imágenes y "Leer más"
metadata:
  type: project
---

Desde el 23/11/2026 (Kit 70), las semanas en las que además del podcast hay
informe de lunación, ingreso del Sol u otro contenido nuevo llevan un mail
distinto: asunto corto y neutro ("Contenidos de la semana"), título "¡Muchos
contenidos esta semana!", un párrafo índice con los enlaces y una sección `##`
por contenido —imagen enlazada, primer párrafo, `[Leer más]`— con **el podcast
al final** y completo. Lo pidió Seba así y dijo que ese va a ser el tono.

**Why:** el mail del Kit asume que el episodio es lo único de la semana; cuando
hay tres contenidos, uno solo con botón deja los otros dos invisibles.

**How to apply:** el cuerpo va en `borradores/AAAA-MM-semana-NN.md`, **nunca en
el `.md` del Kit**, porque ese alimenta también `/kit/NN/` por `kit-paginas.js`.
Las imágenes del mail van en `public/img/mail/` **en jpg** (webp no lo muestra
el Outlook de escritorio) y tienen que estar en vivo antes de la prueba.
`brevo-campania.js` entiende `![alt|340](url)` y
`[![alt|340](url)](enlace)` desde ese día. Si Seba ya editó el asunto en el
panel, no crear otra campaña: `PUT /emailCampaigns/<id>` con solo
`htmlContent`. Lo demás sigue en [[feedback_kit_podcast]] y
[[project_mailing_brevo]].
