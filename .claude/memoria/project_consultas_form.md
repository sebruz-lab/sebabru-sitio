---
name: project-consultas-form
description: Formulario de consultas en /consultas; variable de entorno de su planilla y estado de PayPal
metadata:
  node_type: memory
  type: project
  originSessionId: 6888d124-24e8-4b68-94bc-9df062ec3099
  modified: 2026-11-04T02:49:45.796Z
---

El formulario de /consultas (creado el 2026-11-03) escribe en una planilla
**distinta** de la de las inscripciones: el id va en `SHEETS_SPREADSHEET_CONSULTAS`
dentro de `functions/.env`, que no está en git. Si se recrea el `.env` o se
deploya desde otra máquina, sin esa variable la función falla con "Falta la
planilla del formulario consultas".

Cobra por los tres medios: Mercado Pago, transferencia y **PayPal**
(USD 90), con WhatsApp como alternativa desde el exterior. PayPal pasó a
producción el 2026-11-04 (`PAYPAL_ENV=live` en `functions/.env`): hasta
ese día estuvo en sandbox desde el primer commit del repo, así que
**ningún pago internacional entró nunca**, en ningún curso.

Ver [[project_deploy]] y [[feedback_deploy_requiere_commit]].
