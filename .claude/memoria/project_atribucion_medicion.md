---
name: project_atribucion_medicion
description: "De dónde viene cada persona: utm first-touch, \"¿Cómo llegaste?\" y el monto del purchase; probado circuito por circuito el 16/12/2026, con tres piezas nuevas sin publicar"
metadata:
  node_type: memory
  type: project
  originSessionId: 6c3f7d52-972f-46a7-8bc7-4637db4799f8
  modified: 2026-12-06T15:46:00.764Z
---

**EN VIVO desde el 06/12/2026** (commit `8e5454d`): 279 archivos, las ocho
functions que toca (`crearPago`, `crearPagoPaypal`, `crearPagoLibro`,
`registrarInscripcion`, `procesarInscripcion`, `escribirFilaPadron`,
`adminPadron`, `aulaAlPadron`, más `suscribir` que había salido antes) y el
frontend por push. El relevamiento de qué mide el sitio quedó en `MEDICION.md`,
en la raíz del repo.

**Estuvo cinco días sin commitear y eso tuvo una consecuencia que conviene
recordar: un deploy de CUALQUIER function publica el `index.js` entero del
árbol de trabajo.** El 06/12/2026 se deployó `suscribir` por un motivo
inconexo (el tope de mails de Brevo) y eso puso en vivo la parte de este
trabajo que toca esa function, sola, mientras el resto esperaba. No rompió
nada —la utm llegaba vacía y se guardaba `null`— pero la regla es: **trabajo
en `functions/` sin commitear es trabajo que se publica solo en el próximo
deploy ajeno.** O se termina, o se guarda aparte.

Tres decisiones de Seba que no se deducen del código:

1. **La utm es la PRIMERA y dura 30 días**, para todo (inscripciones,
   suscripciones y compras). Antes `public/origen.js` guardaba la última y por
   60 días. La contracara, aceptada a propósito: quien llegó por Instagram hace
   veinte días y hoy entra por el mailing queda atribuido a Instagram.
2. **"¿Cómo llegaste?" es UNA sola pregunta y es opcional**, sólo en las cuatro
   formaciones 2027. Se descartaron el "¿Quién te recomendó?" y el campo de
   texto de "Otro": una sola columna, y quien no contesta se inscribe igual.
   No va en el checkout de los cursos grabados: sería un paso más antes de
   pagar.
3. **Las transferencias no generan `purchase` en GA4.** Una transferencia
   avisada es alguien que dijo que pagó, no plata que entró; mismo criterio que
   Finanzas.

Dos trampas que costaron tiempo y conviene no repetir:

- **El campo nuevo NO puede ser `requerido` en el servidor.** El bucle de
  validación de `registrarInscripcion` contesta 400 **sin custodiar nada**, así
  que una página abierta desde antes del deploy perdería la inscripción. Es el
  mismo problema que documenta `opcionesViejas`. Ver
  [[feedback_nunca_perder_datos]].
- **Las utm del mailing no van en el `.md` del borrador.** Ese archivo lo lee
  también `kit-paginas.js` para armar `/kit/NN/`, así que quedarían pegadas a
  los links del sitio. Las agrega `brevo-campania.js` sobre el HTML ya armado,
  que es la única salida que es el mail.

El monto del `purchase` sale del servidor (`crearPago` y compañía ahora
devuelven `precio`/`moneda`), se anota con `window.sbCompraPendiente()` en
`origen.js` y lo levanta la página de vuelta. Si falta, el evento va **sin**
`value`: un `value: 0` mentiría. Ver [[project_deploy]] y
[[feedback_verificar_deploy_de_verdad]] para publicarlo.

---

## La verificación del 16/12/2026

Hasta esa fecha **nadie había probado que los eventos se disparen**: la tabla
de `MEDICION.md` salía de leer el código. El banco de pruebas quedó en
`C:\dev\scratch\medicion-prueba` (Puppeteer sobre el Chrome instalado, sirve
`public/` en local, contesta las functions con respuestas enlatadas, cero hits
a GA4 y cero compras). **20 circuitos en verde.** Cómo se corre y sus cuatro
trampas están en la sección "Cómo se comprueba" de `MEDICION.md`; la que más
costó: hay que servir `/cartas/` desde `C:/dev/tucarta/dist`, porque
`inscripcion.js` importa `/cartas/buscador-lugares.js` y sin eso **el
formulario de inscripción no aparece**.

Dos dudas que quedaron cerradas: el formulario de consultas, que va en un
`<iframe>`, **sí** levanta la utm de la página madre (mismo `localStorage`,
mismo origen); y la utm first-touch **no** se pisa con un segundo aterrizaje.

## Tres piezas nuevas, hechas y SIN PUBLICAR (las publica otra ventana)

1. **`public/origen.js` ahora mide los clics con `data-ga`.** `medicion.js` lo
   cargan 204 de 275 páginas, así que afuera quedaban justo los clics que
   cierran un circuito (la comunidad de WhatsApp, escribirle a Clari). **Los
   dos no pueden correr juntos**: `medicion.js` prende
   `window.sbMedicionCompleta` y el de `origen.js` se corre a un lado, o cada
   clic se mide dos veces. Eventos nuevos: `comunidad_whatsapp` y
   `contacto_whatsapp`. El ícono de WhatsApp del pie **no** se marca.
2. **`functions/mails.js`: utm en los siete transaccionales.** Va al mandar y
   no al encolar, así se redeploya **una sola** function
   (`--only functions:enviarMailEncolado`) en vez de las ocho que encolan. Un
   push a `main` NO la publica.
3. **`/cartas/` carga `origen.js`** (`C:\dev\tucarta\ui\index.html`). Repo
   aparte: se publica con un tag de la calculadora, no con el deploy del sitio.

**Cuidado con el árbol de ese día:** otra ventana estaba editando
`public/index.html` y el schema de muchas páginas al mismo tiempo. El script
que subió los `?v=` reescribió 273 HTML enteros; las ediciones ajenas
sobrevivieron, pero es la carrera que describe [[feedback_git_drive_clon]].

