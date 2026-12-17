---
name: project-formularios-velocidad
description: Por qué los formularios escriben en colas de Firestore y no en línea; los números medidos del arranque en frío y qué costaría pagarlo
metadata:
  node_type: memory
  type: project
  originSessionId: bb5f0c27-caee-4da0-aef0-5cfa015a664a
  modified: 2026-11-14T13:59:09.803Z
---

Los formularios tardaban **~15 segundos** en contestar. Arreglado el
2026-11-13 y el 2026-11-14 (commits `7b252ad` y `27bc77b`).

**El principio, que vale para cualquier endpoint nuevo:** en una function v1
la instancia se congela después del `res.send()`, así que lo lento no se puede
"hacer después" dentro del mismo pedido. Se escribe en una cola de Firestore y
lo hace un trigger. Hay cuatro colas, todas cerradas de los dos lados en
`firestore.rules`:

| Cola | La vacía | Qué hace |
|---|---|---|
| `agenda_pedidos` / `inscripciones_pendientes` | `procesarPedidoDeAgenda` / `procesarInscripcion` | reparte una inscripción entera |
| `filas_planilla` | `escribirFilaPlanilla` | la fila en Google Sheets |
| `mails_salientes` | `enviarMailEncolado` | los mails por Gmail |
| `brevo_contactos` | `sincronizarContactoBrevo` | el alta en el mailing |

`registrarInscripcion` contesta después de **una sola escritura**. El truco es
que `.doc()` sin argumentos **genera el id en la librería, sin ir a la red**
(medido: 1 ms con la red cortada), así que el enlace firmado de la agenda se
arma antes de escribir y no hace falta un viaje previo. El pedido se escribe
en `agenda_pedidos` y no en una colección aparte porque `pedidoDeAgenda` hace
un `get()` de ahí: si lo creara el trigger, quien aprieta "Elegí el día y la
hora" enseguida vería `token_invalido`.

**Todo lo que encola un trigger con `retry: true` lleva un id derivado del id
de la inscripción**, no uno al azar. Los triggers son at-least-once: con
`.add()`, un reintento duplica la fila en la planilla y manda el aviso dos
veces, y nadie se entera. `encolarMail`, `encolarContactoBrevo` y
`encolarFilaPlanilla` aceptan `id` justamente para eso.

**La fila de la planilla se busca por id, no por número** (desde el
2026-11-14). La hoja Consultas tiene una columna **"ID del pedido"** que
`escribirFilaPlanilla` llena, y `filaDelPedido` busca ahí para escribir el día
y la hora del turno. Antes se guardaba el rango absoluto
(`Consultas!A7:AG7`) y se sacaba el número: si Seba borraba o insertaba una
fila **del medio** a mano, las de abajo se movían y ese número apuntaba a otra
persona — al reprogramar, el día y la hora se escribían en la fila de un
tercero. El número guardado quedó como respaldo para los pedidos anteriores a
la columna, y cuando se usa se loguea ("Fila encontrada por el numero
guardado, no por id"). **Mientras aparezca ese log, borrar filas del medio
sigue siendo peligroso para esos pedidos viejos**: conviene vaciar el
contenido en lugar de borrar la fila.

**Los números medidos, que son lo que evita discutir de memoria:**

- Caliente: **0,57 s**, de los cuales **0,44 s son el viaje a us-central1**.
  Un `OPTIONS` que no hace *nada* tarda lo mismo. O sea que el código ya está
  en el piso: optimizar más no puede dar casi nada.
- En frío: **4,0 s**. Es el 90% de lo que todavía se espera.
- El arranque carga **426 archivos** (eran 761): `mercadopago`, `nodemailer`,
  `google-auth-library`, `@googleapis/sheets` y `@googleapis/calendar` tienen
  `require` perezoso. Si se agrega una dependencia pesada arriba del archivo,
  la pagan las 35 functions.

**Contra el arranque en frío hay dos caminos.** El gratis está puesto:
`mantenerDespierto`, una function programada (`*/5 8-23`, hora de Argentina)
que le pega un `OPTIONS` a `registrarInscripcion`, `suscribir` y
`reservarTurno`. Un solo trabajo de Cloud Scheduler para los tres, porque
Scheduler regala 3 y no conviene gastarlos. **No es una garantía**: Google
puede apagar la instancia igual y mantiene una sola. Loguea cuánto tardó cada
ping, y esos son los números para decidir el otro camino.

El otro es pagar `minInstances: 1`. **Entre USD 1,50 y 4,20 por mes por
function**, y el detalle que no es obvio: los 512 MB que tienen hoy existen
sólo para cargar los módulos con el doble de CPU en el arranque en frío (en v1
la CPU va con la memoria). Con la instancia siempre prendida no hay arranque
que acelerar, así que **se vuelve a 256 MB** — y eso es lo que baja la cuenta
de 4,20 a 1,50. Pagar y bajar la memoria van juntos.

**Lo que se deja en línea a propósito:** el evento en Google Calendar de
`reservarTurno` (si el turno no entra en el calendario, el turno no existe, y
eso la persona lo tiene que saber antes de ver "listo") y los `sendMail` de
`mpWebhook`, `exitoPaypal` y `enviarCartaInscripcion` (ahí no espera una
persona). También se sigue validando el formato del mail antes de contestar:
es microsegundos de CPU y evita mandar una confirmación a un typo.

**No hay un `formId` de prueba.** Los tres que existen
(`consultas`, `consultas-regalo`, `tu-identidad-en-el-cielo`) escriben en una
planilla de verdad y mandan la confirmación a la dirección que se les ponga,
así que una prueba de punta a punta la tiene que hacer Seba.

Ver [[project_consultas_form]], [[project_agendador]], [[project_mailing_brevo]]
y [[feedback_verificar_deploy_de_verdad]].
