---
name: feedback-hora-es-ar
description: "toLocaleString('es-AR') en Node da reloj de 12 horas SIN AM/PM; siempre pasar hour12 false"
metadata:
  node_type: memory
  type: feedback
  originSessionId: ba612f9f-14ff-4f3f-bc9e-6be3e363d52f
  modified: 2026-11-28T20:16:00.657Z
---

En Node 22 / ICU 77, `new Date().toLocaleString('es-AR', { timeZone: ... })`
devuelve **reloj de 12 horas y sin marcador AM/PM**: las 15:50:51 salen como
`28/11/2026, 03:50:51`. En el navegador el mismo locale da 24 horas, así que
no se nota probando en la consola del browser.

**Why:** detectado el 28/11/2026 en la auditoría de frontend. Afecta a
`padron.alta` y a las filas que van a las planillas de Sheets (tres lugares en
`functions/index.js`). Nadie puede distinguir las 3 de la mañana de las 3 de
la tarde, y además `fechaDeAlta()` del panel parsea ese texto como 24 horas,
así que **ordenar la planilla por Alta ubica cualquier alta de la tarde como
si fuera de la madrugada**. El `CLAUDE.md` documenta el formato esperado como
`25/11/2026, 14:30:05`, o sea 24 horas: es una regresión silenciosa, muy
probablemente por un cambio de ICU al actualizar Node.

**How to apply:** en todo `toLocaleString('es-AR', ...)` que escriba una hora
para que la lea una persona, agregar `hour12: false` (o `hourCycle: 'h23'`).
Vale para cualquier fecha nueva que se escriba en Firestore o en Sheets.
Ver [[project-auditoria-frontend-2026-11]].
