# Qué mide el sitio

Para: Seba, para decidir cuáles marcar como **eventos clave** en GA4.
Relevado el 05/12/2026. **Probado circuito por circuito el 16/12/2026**: ver
"Cómo se comprueba" al final. Hasta esa fecha esta tabla salía de leer el
código, no de verlo andar.

El ID de medición es **`G-GDLRMR5D57`**, y es el único del sitio: no hay
contenedor de Tag Manager. El snippet está **copiado en 270 archivos HTML**,
uno por página — no hay un encabezado compartido —, así que cambiar algo del
snippet es cambiarlo 270 veces. (El único JS que cargan todas las páginas es
`public/origen.js`, que es el lugar natural si alguna vez hay que centralizar.)

Los eventos salen de dos lugares:

- **Los escritos a mano**, con un `gtag('event', ...)` en el código. Son los
  de las tablas de abajo.
- **Los declarativos**, que se escriben como atributos en el HTML
  (`data-ga="nombre_evento"`) y los manda `public/medicion.js`. Están al final,
  en su propia sección.

Y arriba de todo eso, GA4 agrega los suyos solo (`page_view`, `session_start`,
`first_visit`, `scroll`, `click` a sitios externos): no están acá porque no
salen de nuestro código.

---

## Lo que yo marcaría como evento clave

Cuatro, y en este orden:

| evento | por qué |
|---|---|
| **`purchase`** | Es el único que lleva plata. Desde el 05/12/2026 viaja con `value` y `currency` de verdad; antes llegaba casi siempre sin monto, y de ahí los $0 de ingresos del informe. |
| **`inscripcion`** | Una inscripción a una formación. Es la conversión más valiosa del sitio y no pasa por ningún checkout, así que si no se marca, no se ve en ningún informe de conversiones. |
| **`suscripcion`** | Alguien entró a la lista. Es el primer paso de casi todo lo demás. |
| **`turno_reservado`** | Una sesión agendada. Es el cierre del circuito de consultas. |

**`begin_checkout`** conviene dejarlo **sin** marcar: sirve justamente para
comparar contra `purchase` y ver cuántos se caen en el medio. Si se marca como
clave, pesa igual que una compra y la tasa de conversión deja de querer decir
algo.

Ojo con una trampa: **ARS y USD no se suman**. PayPal cobra en dólares y
Mercado Pago en pesos, y GA4 los convierte a la moneda de la propiedad con su
propio tipo de cambio. El total de ingresos de GA4 va a ser parecido al real,
no igual; el número que vale para la contabilidad es el del panel de Finanzas.

---

## Compras y checkout

| evento | dónde | cuándo se dispara | lleva monto |
|---|---|---|---|
| `purchase` | [gracias.html:203](public/escuela/abierta/gracias.html#L203) | vuelve de pagar un curso y el pago está aprobado | **sí** |
| `purchase` | [lilith/pedido/index.html](public/lilith/pedido/index.html) | vuelve de pagar el libro por Mercado Pago | **sí** |
| `purchase` | [consultas/index.html](public/consultas/index.html) | vuelve de pagar una consulta (`?pago=ok`) | **sí** |
| `begin_checkout` | [abierta/index.html:1270](public/escuela/abierta/index.html#L1270) y [:1288](public/escuela/abierta/index.html#L1288) | toca "Pagar" en la vidriera de cursos (MP / PayPal) | sí |
| `begin_checkout` | [aula-abierta.js:393](public/escuela/aula-abierta.js#L393) y [:411](public/escuela/aula-abierta.js#L411) | toca "Pagar" dentro de un aula (MP / PayPal) | sí |
| `pago_comprobante` | [abierta/index.html:1302](public/escuela/abierta/index.html#L1302), [aula-abierta.js:341](public/escuela/aula-abierta.js#L341) | avisa una transferencia por WhatsApp | no |

**Las transferencias no generan `purchase`, a propósito.** Una transferencia
avisada es alguien que dijo que pagó, no plata que entró: se confirma a mano.
Es el mismo criterio que usa la pestaña de Finanzas. Se miden con
`pago_comprobante`.

**De dónde sale el monto.** Lo dice el servidor, en la respuesta de
`crearPago` / `crearPagoPaypal` / `crearPagoLibro`: es el único que aplicó el
cupón. La página lo deja anotado al arrancar el pago
(`window.sbCompraPendiente`, en `origen.js`) y la página de vuelta lo levanta.
Si por lo que sea no está (otro navegador, sin `localStorage`), el `purchase`
se manda igual **sin** `value`: una compra sin plata se cuenta, un `value: 0`
mentiría.

---

## Formularios

| evento | dónde | cuándo se dispara |
|---|---|---|
| `inscripcion` | [inscripcion.js:444](public/formaciones/inscripcion.js#L444) | se registró una inscripción a una formación |
| `inscripcion` | [consultas/formulario.html](public/consultas/formulario.html) | se registró un pedido de consulta (o de consulta regalada) |
| `inscripcion_inicio` | [inscripcion.js:267](public/formaciones/inscripcion.js#L267), `consultas/formulario.html` | empezó a llenar el formulario (una vez) |
| `inscripcion_error` | [inscripcion.js:243](public/formaciones/inscripcion.js#L243) y [:255](public/formaciones/inscripcion.js#L255), `consultas/formulario.html` | el envío se rechazó; el parámetro `motivo` dice qué campo |
| `lugar_sin_resultado` | [inscripcion.js:380](public/formaciones/inscripcion.js#L380), `consultas/formulario.html` | el buscador no encontró el lugar de nacimiento |
| `suscripcion` | [suscribirse.js:401](public/suscribirse.js#L401) | se anotó en la lista; `origen` dice desde qué página |
| `ebook_atajo` | [suscribirse.js:278](public/suscribirse.js#L278) | ya estaba suscripto y fue directo al libro |

La pareja `inscripcion_inicio` / `inscripcion` es la que dice **cuántos
abandonan el formulario**, y `inscripcion_error` con su `motivo` dice en qué
campo se trancan. Es el par más útil de toda esta lista después de `purchase`.

---

## Agenda de consultas

| evento | dónde | cuándo se dispara |
|---|---|---|
| `turno_inicio` | [agenda.js:861](public/consultas/agenda/agenda.js#L861) y [:864](public/consultas/agenda/agenda.js#L864) | abrió el agendador; `entrada` dice si llegó por el enlace del mail (`pedido`) o suelto |
| `turno_reservado` | [agenda.js:666](public/consultas/agenda/agenda.js#L666) | reservó un horario |
| `turno_cancelado` | [agenda.js:697](public/consultas/agenda/agenda.js#L697) | canceló |
| `turno_error` | [agenda.js:631](public/consultas/agenda/agenda.js#L631), [:655](public/consultas/agenda/agenda.js#L655), [:794](public/consultas/agenda/agenda.js#L794) | falló algo; `motivo` dice qué |

Estos no se miden cuando la pantalla es la vista previa del panel: eso sería
contar los clics de Seba como si fueran de alguien.

---

## Lectura y contenido

| evento | dónde | cuándo se dispara |
|---|---|---|
| `calculadora_abierta` | [calc-lunacion.js:163](public/calc-lunacion.js#L163), `tu-identidad-en-el-cielo/index.html` | abrió la calculadora de cartas |
| `lectura_punto` | [carta-natal/madre.js:157](public/carta-natal/madre.js#L157) | abrió la ficha de un punto en una página de `/carta-natal/` |
| `lectura_signo` | [carta-natal/madre.js:164](public/carta-natal/madre.js#L164) | abrió un signo dentro de esa ficha |
| `ebook_abierto` | [ebook/lector.js](public/tu-identidad-en-el-cielo/ebook/lector.js), [manual/lector.js](public/escuela/manual/lector.js) | abrió un libro en el lector |
| `ebook_progreso` | los mismos dos lectores | pasó un umbral de lectura (capítulo y porcentaje) |
| `scroll_profundidad` | [medicion.js:135](public/medicion.js#L135) | llegó al 25, 50, 75 o 90% de la página |

---

## Aulas y accesos

| evento | dónde | cuándo se dispara |
|---|---|---|
| `clase_gratis_reproducida` | [aula-abierta.js:154](public/escuela/aula-abierta.js#L154) | reprodujo la clase de muestra |
| `muestra_gratis` | [aula-abierta.js:504](public/escuela/aula-abierta.js#L504) | pidió la muestra gratis |
| `canje_regalo` | [canjear/index.html:304](public/canjear/index.html#L304) | canjeó un código de regalo |
| `activar_enlace` | [canjear/index.html:335](public/canjear/index.html#L335) | activó un enlace de acceso |
| `manual_habilitado` | [manual.js:107](public/escuela/manual/manual.js#L107) | se le habilitó el manual |

---

## Los declarativos (`data-ga`)

Estos no están escritos en el código: están puestos como atributos en el HTML
y los manda `public/medicion.js`. Viven sobre todo en las páginas de venta
(`/lilith/`, `/linaje/`, `/tu-identidad-en-el-cielo/`) y en las 200 y pico
páginas generadas de `/carta-natal/` y `/signos/`.

| evento | veces en el sitio | qué es |
|---|---|---|
| `clic_calculadora` | 366 | botón a la calculadora desde una página de SEO |
| `comunidad_whatsapp` | 10 | botón de sumarse a la comunidad de WhatsApp |
| `contacto_whatsapp` | 4 | escribirle a Clari, o comprar el libro desde Argentina |
| `clic_curso` | 180 | botón a un curso desde una página de SEO |
| `click_amazon` | 15 | link a Amazon desde una página de libro |
| `seccion_visible` | 8 | una sección del recorrido quedó a la vista |
| `clase_gratis` | 4 | botón de la clase de muestra |
| `pago_mercadopago` | 3 | botón de pago por MP (lleva monto) |
| `pago_comprobante` | 3 | avisó la transferencia |
| `hero_boton` | 3 | botón del encabezado de una página de venta |
| `pago_paypal` | 2 | botón de pago por PayPal (lleva monto) |
| `manual_leer`, `ebook_leer`, `calculadora_abrir` | 2 cada uno | botones de lectura |
| `regalo_activado`, `pedir_libro_promo`, `pago_exterior`, `pago_alias_copiado`, `curso_abierto` | 1 cada uno | botones sueltos |

Los dos primeros, `clic_calculadora` y `clic_curso`, son los que dicen si las
páginas de SEO traen gente **hacia adentro** o si se leen y se van. Con 159
clics en tres meses desde el buscador, es el dato que conviene mirar antes de
escribir más páginas.

**Los clics marcados los mide `origen.js` desde el 16/12/2026, no sólo
`medicion.js`.** Y es el cambio que hizo falta para que los dos de arriba
existan: `medicion.js` lo cargan 204 de las 275 páginas —las de venta y las
generadas—, así que afuera quedaban justo los clics que cierran un circuito.
Sumarse a la comunidad vive en la home, en `/suscribirse/`, en `/signos/` y en
las ocho páginas de lunación; escribirle a Clari, en la home y en el
agendador. En ninguna había nadie escuchando: poner el atributo no alcanzaba.

El listener de `origen.js` es **el básico**: nombre del evento y cuatro
parámetros de texto. Lo que lee precios, sigue descuentos y anota la compra
pendiente sigue en `medicion.js`. **Los dos no pueden correr juntos**, porque
en una página con los dos archivos cada clic se mediría dos veces:
`medicion.js` prende `window.sbMedicionCompleta` al cargar y el de `origen.js`
se corre a un lado. La bandera se mira al momento del clic, así que el orden
de carga no importa.

**El ícono de WhatsApp del pie no se mide, a propósito.** Está en unas sesenta
páginas y no es la intención de nada: marcarlo ahogaría los cuatro clics que
sí dicen algo. La diferencia es que los marcados tienen texto propio y piden
algo concreto.

---

## De dónde vino cada persona

Aparte de GA4, el sitio guarda la atribución del lado nuestro, que es la que
sobrevive a un cambio de herramienta:

- **La utm** (`utm_source`, `utm_medium`, `utm_campaign`) la guarda
  `public/origen.js` al aterrizar: **la primera, por 30 días**. Queda en las
  compras (`compras`), en las inscripciones (tres columnas en la planilla y en
  el padrón) y en las suscripciones (`suscripciones/{mail}`).
- **"¿Cómo llegaste?"** es la pregunta del formulario de las cuatro
  formaciones, opcional, en la columna "Cómo llegó" de la planilla y del
  padrón. Es lo que la utm no puede decir: por qué link entró no es lo mismo
  que qué la decidió.

**`/cartas/` también la guarda, desde el 16/12/2026.** La calculadora es otro
repo (`C:\dev\tucarta`) y era el único lugar del dominio donde una utm se
perdía: GA4 la veía, nosotros no, así que de quien aterrizaba ahí y después se
suscribía no quedaba de dónde vino. Carga `/origen.js` del sitio, que es el
mismo `localStorage` por ser el mismo origen. **Se publica con un tag de la
calculadora, no con el deploy del sitio.**

**Lo único que sigue sin utm propia es el turno.** `reservarTurno` no manda
`origen`, y está bien: un pedido `directo` llega por un enlace que manda Seba
a mano, y uno que viene del formulario ya la tiene anotada en la planilla de
consultas.

---

## Cómo se escribe una utm (desde el 10/12/2026)

Una sola forma por red, en minúscula y sin acentos. Antes Instagram aparecía
en GA4 partido en seis filas (`ig/social`, `instagram/manychat`, `links/bio` y
tres referidos sin etiquetar) y ninguna parecía importante, cuando juntas eran
el canal más grande del sitio: unas 760 visitas en 28 días.

| dónde está el enlace | utm_source | utm_medium |
|---|---|---|
| bio de Instagram (lleva a `/links/`) | `instagram` | `bio` |
| mensaje automático de ManyChat | `instagram` | `manychat` |
| historia de Instagram | `instagram` | `historia` |
| mensaje directo a mano | `instagram` | `dm` |
| comunidad de WhatsApp | `whatsapp` | `comunidad` |
| estado de WhatsApp | `whatsapp` | `estado` |
| mailing de Brevo | `mail` | `newsletter` (lo pone `brevo-campania.js`) |

`utm_campaign` dice **qué** se promociona (`ebook-dic`, `wrapped2026`,
`regalo2026`), no dónde: así la misma campaña se compara entre canales.

Dos reglas que no son de estilo:

- **Nunca una utm en un enlace interno.** En GA4 una utm abre una sesión nueva,
  así que le roba la visita al canal que la trajo. Es lo que hacía `/links/`
  con `utm_source=links`: quien llegaba desde la bio quedaba contado como
  "links". Un clic adentro del sitio se mide con `data-ga` (en `/links/` es
  `links_clic`, con `data-ga-destino`).
- **Un enlace sin utm desde Instagram o WhatsApp no se pierde, pero se
  desdibuja.** Instagram llega como `l.instagram.com / referral`, sin decir si
  fue la bio, una historia o ManyChat. WhatsApp ni siquiera manda el referido:
  cae en `(direct)`, que es donde hoy está la mayoría de las conversiones sin
  explicar.

---

## La convención, canal por canal

La tabla de arriba cubre Instagram, WhatsApp y el mailing. Lo que faltaba
escribir es el resto, que es donde había nombres distintos para lo mismo:

| dónde está el enlace | utm_source | utm_medium | quién lo escribe |
|---|---|---|---|
| descripción de un video de YouTube | `youtube` | `descripcion` | a mano |
| comentario fijado de un video | `youtube` | `comentario` | a mano |
| descripción del podcast en Spotify | `spotify` | `descripcion` | a mano |
| campaña de Brevo | `mail` | `newsletter` | `brevo-campania.js` |
| mail transaccional | `mail` | el motivo del mail | `mails.js`, al mandarlo |
| vuelta del doble opt-in | `mail` | `confirmacion` | `index.js` |

**Los mails transaccionales llevan utm desde el 16/12/2026.** Antes salían con
los enlaces pelados, así que un clic desde una confirmación de compra o de
inscripción caía en `(direct)`: la mayoría de los clientes de correo no manda
referido, así que GA4 no tiene de dónde sacar que vino de un mail.

Tres decisiones de ese arreglo que no se deducen del código:

- **Va en `mails.js`, al mandar, y no en cada armador de mail.** Es el único
  lugar por donde pasan los siete transaccionales, y así la única function que
  hay que redeployar es `enviarMailEncolado`, en vez de las ocho que encolan.
  Además el documento de `mails_salientes` guarda el mail tal como lo armó
  quien lo pidió: cambiar la convención no reescribe la cola.
- **El `utm_medium` sale del `motivo`**, que ya dice qué es el mail
  (`compra`, `inscripcion`, `turno`, `titulo`). Un motivo nuevo cae en
  `transaccional`, que es honesto y no obliga a mantener una tabla.
- **La baja y la política de privacidad no llevan utm** (`SIN_UTM`). No son
  una visita que queramos atribuir, y en GA4 una utm abre una sesión nueva:
  las bajas se contarían como tráfico del mailing e inflarían el canal.
  Tampoco la llevan las hojas que imprime el servidor, que ni siquiera llaman
  a `gtag('config')`.

Lo que queda **fuera del repo** y hay que pasar a mano: la bio de Instagram,
las descripciones de YouTube y la de Spotify.

---

## Cómo se comprueba

El banco de pruebas vive en `C:\dev\scratch\medicion-prueba` (Puppeteer sobre
el Chrome instalado). Sirve `public/` en local, reemplaza `window.dataLayer`
por un colector, contesta las llamadas a `cloudfunctions.net` con respuestas
enlatadas y recorre cada circuito. **No manda un solo hit a GA4 ni toca
producción**: no hay compras de prueba, ni altas, ni turnos.

    node servidor.js "G:/Mi unidad/Seba Bru/SITIO/public" 8787 "C:/dev/tucarta/dist"
    node probar.js

Cuatro cosas que conviene saber antes de tocarlo:

- **El enganche es `window.dataLayer`, no `window.gtag`.** Cada página define
  `function gtag(){dataLayer.push(arguments)}` **después** de la inyección, así
  que pisar `gtag` no sirve. Lo que sobrevive es el arreglo, porque las páginas
  hacen `window.dataLayer = window.dataLayer || []`.
- **Hay que servir `/cartas/` desde el build de la calculadora.**
  `inscripcion.js` importa `/cartas/buscador-lugares.js`, que no vive en
  `public/`. Sin eso da 404, el módulo no carga y **el formulario de
  inscripción no aparece**: la primera corrida dio cuatro circuitos en rojo
  por esto y no por un problema del sitio.
- **Cada circuito va en su propio contexto del navegador.** Comparten
  `localStorage` si no, y eso ya mintió una vez: después de suscribirse,
  `/ebook/` muestra el atajo al libro en lugar del formulario, porque le quedó
  la marca de suscripto.
- **El lugar de nacimiento hay que elegirlo de la lista**, no alcanza con
  escribirlo: si no, el formulario corta con `inscripcion_error` motivo
  `lugar`. Es el único campo que se maneja así.

Lo que la corrida del 16/12/2026 dejó comprobado, además de los 20 circuitos en
verde: la inscripción manda `origen` y `comoLlegaste`; la suscripción manda
`origen` y `utm`; el `purchase` de los tres checkouts viaja con `value` y
`currency`; un segundo aterrizaje con otra utm **no pisa** a la primera; y el
formulario de consultas, que va en un `<iframe>`, levanta igual la utm que
guardó la página madre, con la landing correcta (`/consultas/`). Esa última era
la duda abierta del relevamiento.
