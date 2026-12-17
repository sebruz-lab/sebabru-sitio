---
name: Curso por defecto para nuevos usuarios — sin acceso
description: Los nuevos usuarios se crean con cursos:[] (sin acceso a nada por defecto) desde 2026-05-29.
type: project
originSessionId: 484f002f-547c-4f3b-bc10-2b7ec8b21705
---
Desde el 2026-05-29, los nuevos usuarios se registran con `cursos: []` en `public/escuela/escuela.js` (dos lugares: Google auth y email registro). No acceden a ningún curso por defecto — el acceso se otorga manualmente.

**Por qué:** Seba quiere control total sobre qué usuarios acceden a qué cursos.
