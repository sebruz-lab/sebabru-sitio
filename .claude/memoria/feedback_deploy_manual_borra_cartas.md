---
name: deploy-manual-borra-cartas
description: "Un `firebase deploy` a mano desde la carpeta del sitio borra sebabru.com/cartas de produccion; siempre deployar con un push a main."
metadata:
  node_type: memory
  type: feedback
  originSessionId: 61615a21-d1b1-4b73-8768-b63f9485cd36
  modified: 2026-11-08T18:45:07.313Z
---

`public/cartas` no existe en el disco ni en el repo: la arma sólo el workflow de GitHub, bajando `tucarta-dist.tar.gz` de la release que apunta `tucarta.version`. Por eso un `firebase deploy --only hosting` desde `g:\Mi unidad\Seba Bru\SITIO` publica el sitio **sin** la calculadora y la borra de producción (404 en `/cartas/`, con el resto del sitio intacto). Pasó el 2026-11-08.

**Por qué:** es el reverso de [[feedback_deploy_requiere_commit]]. Ahí el push pisa al deploy manual; acá el deploy manual pisa al push.

**How to apply:** deployar siempre con un push a `main`. Desde 2026-11-08 hay dos redes: un `predeploy` en `firebase.json` que frena el deploy si falta `public/cartas/index.html`, y el chequeo del sitio (`.github/chequeo/chequeo.mjs`) que mira `/cartas/` en vivo — antes no lo miraba, porque el chequeo de enlaces saltea esa carpeta al no estar en el repo. Si `/cartas/` vuelve a dar 404, se arregla pusheando cualquier commit a `main`.
