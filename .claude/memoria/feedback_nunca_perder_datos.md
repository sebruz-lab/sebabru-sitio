---
name: feedback-nunca-perder-datos
description: "Criterio fijo para todo formulario: guardar el dato aunque se rechace, mail siempre, tres canales (Firestore + planilla + mail) y borrador en el cliente"
metadata:
  node_type: memory
  type: feedback
  originSessionId: abbd9dc3-caa9-482b-b13f-a41df06802d5
  modified: 2026-11-25T22:41:10.998Z
---

Pedido de Seba el 21/11/2026, y vale para **todo formulario futuro**, no sólo
para los que ya existen: si todo está bien, flujo normal; si hay algo raro, el
dato se guarda igual en algún lado, se disparan alarmas, y después él lo carga
a mano. Un rechazo nunca puede ser la única consecuencia de que alguien se
haya tomado el trabajo de escribir.

**Why:** hasta el 22/11/2026 el sitio validaba primero y guardaba al final, así
que cada rechazo tiraba lo escrito. Había pérdidas en 7 endpoints y dos
ocurrían **después de cobrar**: en PayPal el pago se capturaba, quedaba el
candado puesto y la persona veía "gracias" sin recibir nada (y al reintentar,
el candado la mandaba otra vez a "gracias"); y un error transitorio de Mercado
Pago descartaba la dirección de envío del libro ya pagado.

**Ampliado el 25/11/2026, también pedido de Seba:** que el mail salga
automáticamente en cualquier caso, y que haya un segundo registro por si el
mail también falla. `custodiar()` ahora escribe en **tres** lugares y ninguno
cuelga del anterior (`Promise.allSettled`): Firestore
(`datos_sin_procesar`, con TTL de 90 días, alimenta el panel), la **pestaña
`BITACORA`** de la planilla, y el mail. **La bitácora es el único canal que
sobrevive a un Firestore caído**, porque el dato, la ventana anti-repetición y
hasta el mail de alarma viven todos en Firestore. Ahí va el payload
**completo** y una planilla **no vence**: DNI y datos de nacimiento quedan para
siempre, decisión de Seba, y por eso sale de `SHEETS_SPREADSHEET_BITACORA` —
moverla a un archivo más cerrado no es un cambio de código. El campo
`bitacora` del documento dice si la fila salió.

**How to apply:** en el backend, `custodiar()` en vez de un `return
res.status()` seco. **Toda custodia avisa por mail**; lo que evita la
inundación es la ventana anti-repetición por motivo, no el silencio.
`gravedad: 'grave'` + `avisarSiempre: true` saltea la ventana (para plata).
**Nunca custodiar honeypot ni captcha `rechazado`**, y hay tope de 20 por IP
por día: sin eso la bandeja se vuelve spam y deja de leerse. Si el dato quedó
guardado, la respuesta deja de ser un error y pasa a "lo anotamos, te
escribimos". En el frontend, `/borrador.js` (`sbBorrador.cuidar(form,
'nombre')` + `.listo()`), que nunca guarda contraseñas y se carga **sin
`defer`** si lo usa un script en línea.

Cosas que no son obvias y conviene no volver a descubrir: **un `logger.error`
no le avisa a nadie** (hay más de 80 y no hay ninguna alerta configurada sobre
los logs, así que toda alarma va por `mails.encolarMail`); **`envios_carta` y
`envios_titulo` corren sin `retry`** y ahora custodian y **siguen tirando**,
para que el documento quede en `enviado: null` y el barrido lo siga viendo;
**los fallos de las colas también custodian**, que era el agujero grande
(`sincronizarContactoBrevo` anotaba el error y se callaba); y **no custodiar
desde `enviarMailEncolado`**, porque la custodia manda un mail por esa misma
cola y sería un bucle.

El detalle completo está en la sección "Nunca perder un dato que alguien dejó"
de `CLAUDE.md`. Queda pendiente un paso manual fuera del deploy: la política de
TTL de `datos_sin_procesar`, sin la cual la colección acumula DNI y direcciones
para siempre.

Relacionado: [[project-carril-confirmacion]], [[feedback-verificar-deploy-de-verdad]],
[[project-formularios-velocidad]], [[project-consultas-form]].
