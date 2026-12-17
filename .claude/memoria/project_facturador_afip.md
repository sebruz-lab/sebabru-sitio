---
name: project-facturador-afip
description: "Facturador local de Factura C contra el web service de ARCA, en C:\\dev\\facturador-afip; anda en produccion desde 2026-11-07"
metadata:
  node_type: memory
  type: project
  originSessionId: 7e6362a3-b0e1-4c13-9284-3e23c56c282b
  modified: 2026-11-07T03:33:17.266Z
---

`C:\dev\facturador-afip` emite Factura C de monotributo contra WSFEv1 de ARCA. **En producción
y funcionando desde 2026-11-07**: la primera factura real fue la 00003-00000001 por $400.000.
Se corre con `npm run facturar` y abre una pantalla en `127.0.0.1:4747`; `npm run dummy` es el
chequeo de salud.

Datos fiscales: CUIT 20307126444, Sebastián Matías Bruzzese, Atahualpa Yupanqui 0, San Javier,
Córdoba. **Punto de venta 3** ("Factura Electronica - Monotributo - Web Services"). El punto de
venta 2 se creó por error como CAEA contingencia y está dado de baja — ese tipo no sirve para
pedir CAE en línea.

**Códigos de artículo de Seba:** 01 consultas, 02 sesiones, 03 clases. El concepto de AFIP es
**siempre Servicios** (02). El código es solo del renglón impreso: en Factura C el detalle no
viaja por el web service, a AFIP le va únicamente el total.

Decisiones: la llave privada no va a la nube (por eso la herramienta es local); emisión manual,
un botón por venta; solo pesos. Las ventas en USD de PayPal son exportación y van por Factura E,
que todavía no emite — para eso haría falta otro punto de venta tipo "Comprobantes de
Exportacion - Web Services".

A consumidor final no hace falta pedir DNI hasta $10.000.000 por operación (RG 5700/2025), así
que el checkout del sitio no se tocó.

Secretos en `C:\dev\afip\`: `facturador.key`, `cert-prod.crt` (vence 2028-11-06), `config.json`,
`facturas\`, `pendientes\`. Firestore con la misma llave que
[[feedback-videos-curso-manual]].

**Las reglas de la rutina estan tambien en el `LEEME.md` de la herramienta** (seccion "La rutina
de las tandas", agregada el 2026-11-25), para que una ventana abierta fuera de la carpeta del
sitio -- que no carga esta memoria -- pueda armar la tanda igual.

Desde el 2026-11-12 el detalle acepta **periodo de servicio** (`fchServDesde` / `fchServHasta`):
si no coincide con la fecha de emision, el PDF imprime "Periodo facturado". La factura
00003-00000001 es la unica anterior a eso.

Pendiente: notas de crédito (hoy se anulan desde el portal de AFIP), Factura E, y mandar el PDF
por mail. En el sitio quedó el commit 16766af (reglas de `facturas` y columna en
/escuela/admin) **sin deployar** — ver [[feedback-deploy-requiere-commit]]; las reglas además
necesitan `firebase deploy --only firestore:rules`.
