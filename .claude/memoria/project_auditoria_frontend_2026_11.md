---
name: project-auditoria-frontend-2026-11
description: "Auditoría de frontend del 28/11/2026; qué se midió, qué se encontró y qué quedó sin probar"
metadata:
  node_type: memory
  type: project
  originSessionId: ba612f9f-14ff-4f3f-bc9e-6be3e363d52f
  modified: 2026-11-28T20:16:19.294Z
---

Auditoría de frontend de sebabru.com, 28/11/2026, en paralelo con la de
seguridad (ver `AUDITORIA-SEGURIDAD.md` en la raíz del repo). Alcance: lo
público más las aulas; el panel de la escuela quedó afuera. Entrega: informe,
sin arreglar nada.

**Lo que NO hay que volver a medir:**

- Las nueve colas de Firestore estaban todas limpias: nada trabado, nada
  perdido, bandeja de custodia con sólo pruebas resueltas.
- 30 páginas públicas × celular (390 px) y escritorio: **cero desborde
  horizontal, cero errores de consola propios, cero assets 404**, antes y
  después de los cambios de seguridad.
- El camino de `/consultas/` anda de punta a punta: envío → planilla a los 4 s
  → carta natal por mail a los 19 s. Igual la inscripción a `intro27`: fila en
  `padron` a los 3 s.
- `custodiar()` **y la bitácora funcionan**: una custodia de prueba del
  28/11 quedó con `bitacora: true`. Era una duda abierta.
- Los botones de consultas, inscripción y suscripción **sí** se deshabilitan.
  Los de pago no (ver abajo).

**Hallazgo principal, y sale de datos que ya existían:**
`metricas_suscribir` dice que en 6 días **23 personas intentaron suscribirse y
8 se fueron sin nada** (33% quedó suscrito). 4 rechazadas por el chequeo de MX
del dominio, 4 por el captcha. Esa colección existe justamente para responder
esto y nadie la había leído.

**Lo que quedó abierto:** hubo 4 `r_rechazado_mx`, dos de ellos el 25/11 —tres
días después de que se agregara `guardarLoQueDejo('dominio_sin_correo')`— y
**no hay ni un documento de ese motivo** en `datos_sin_procesar`. O los borró
Seba del panel, o esa rama no custodia.

**Herramientas que quedaron, reutilizables:**
`C:\dev\scratch\auditoria-frontend` tiene el arnés de Chrome manejado desde
Node (`recorrer.js` saca las 60 capturas y junta errores de consola; `abrir.js`
deja un Chrome visible con puerto 9222 para reconectarse entre pasos). En
`C:\dev\herramientas-sebabru` quedaron los `_auditar-*.js` de sólo lectura,
con la convención de los `_mirar-*.js`.

**Sin probar:** el checkout con un pago real (pide la tarjeta de Seba) y que
el mail del ebook llegue de verdad (la sesión de Gmail expiró).

**Arreglado y en vivo el mismo 28/11:** el candado del webhook de Mercado
Pago (custodia grave + soltar el candado, como `exitoPaypal`), el `escrito:
null` de `filas_planilla` con su bloque en `revisarPendientes`, el `hour12:
false` en los cuatro `toLocaleString`, el candado de los botones de pago con
su aviso al volver del bfcache, y `sinPais()` en el buscador. Once functions
deployadas, commit `2160369`.

**Sigue abierto:** el 35% que no se suscribe, las custodias de MX que faltan,
la alarma que viaja por la cola de mails, `inscripciones_pendientes` y
`brevo_contactos` sin vigilancia, los rechazos que descartan lo escrito, y la
prolijidad (twitter tags, versiones de `script.js`).

**Los datos de prueba ya se limpiaron** (15 documentos, con
`_borrar-prueba.js`: ids exactos y simulación previa, sin tocar
`mails_salientes`).

Ver [[feedback-hora-es-ar]], [[feedback-nunca-perder-datos]] y
[[project-mailing-brevo]].
