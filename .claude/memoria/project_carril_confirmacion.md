---
name: project-carril-confirmacion
description: Carril con confirmación del captcha; estuvo roto del 21 al 25/11/2026 por el redirectionUrl y el ebook ya entró con plantilla propia
metadata:
  node_type: memory
  type: project
  originSessionId: abbd9dc3-caa9-482b-b13f-a41df06802d5
  modified: 2026-11-25T18:44:38.736Z
---

En vivo desde el 21/11/2026, y **arreglado el 25/11/2026**. Quien tiene el
captcha bloqueado no se pierde: `evaluarTurnstile()` devuelve cuatro estados y
sólo un token forjado cierra la puerta. El resto entra con un mail de
confirmación (se encola `doi: true` y lo manda Brevo).

**Estuvo roto desde el día uno y no se notó hasta el 25/11.** `suscribir`
encolaba sin `redirectUrl` y Brevo contestaba 400 "Redirection url is
missing". Al ser un 4xx, el trigger lo toma por permanente, lo anota y no
reintenta: el alta se perdía **en silencio** mientras la página decía "revisá
tu casilla". El carril nunca dio de alta a nadie. Se descubrió por el resumen
diario de pendientes, que es el único barrido que existe.

**El ebook ya está adentro del carril**, con su propia plantilla de
confirmación (id 10 en Brevo, `doble-optin-ebook.html`): un solo botón
confirma y, por el `redirectUrl` del pedido, deja a la persona en la página
del libro. Lo que lo habilitó fue pasar `plantilla: pedido.plantilla` en la
rama `if (pedido.doi)` del trigger, que es justo lo que antes ignoraba. Esa
plantilla **no** lleva enlace directo al ebook a propósito: si lo llevara, el
libro se entregaría sin confirmar.

**Why:** de 17 intentos de suscripción entre el 21 y el 25/11 sólo 6 se
completaron. Cuatro personas quedaron afuera por el captcha (dos por el 400,
dos por el rechazo del ebook) y hubo que cargarlas a mano. No es un caso de
borde: es cerca de un cuarto de los intentos.

**How to apply:** las decisiones viven en `confirmacionDeAlta(origen)` de
`functions/index.js` — plantilla y URL de vuelta por origen, con fail-closed
si falta la plantilla de ese origen. Para medir, `metricas_suscribir/{fecha}`:
`r_degradado_doi` contra `r_suscrito` dice qué porcentaje cae por el captcha, y
ese número decide si conviene subir el corte de 15 s del front. **Un 200 del
endpoint no prueba nada**: lo que prueba es que el documento desapareció de
`brevo_contactos` (el trigger borra sólo lo que terminó bien) y que el contacto
está en la lista. Las herramientas son `brevo-plantilla.js` y
`brevo-probar-doi.js` en `C:\dev\herramientas-sebabru`.

Relacionado: [[project-mailing-brevo]], [[feedback-mails-estilo]],
[[project-ebook-identidad]], [[feedback-verificar-deploy-de-verdad]].
