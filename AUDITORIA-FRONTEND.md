# Auditoría de frontend — 28 de noviembre de 2026

Es la primera. Corrió en paralelo con la auditoría de seguridad del mismo día
(ver `AUDITORIA-SEGURIDAD.md`), y las dos se cruzaron: un hallazgo de acá entró
allá y uno de allá se verificó acá.

La pregunta que se hizo esta auditoría no es "¿esto es seguro?" sino **"¿lo que
una persona escribe llega hasta el final, y el camino es cómodo?"**. Dos ejes,
en este orden:

1. Que no se pierda ningún dato y que nada quede colgado.
2. Que la experiencia sea cómoda, en celular y en escritorio.

**Alcance:** lo público más las aulas. El panel de la escuela quedó afuera
(cambió mucho esa semana y lo usa una sola persona) y la calculadora de cartas
también.

---

## Qué se revisó, y con qué

| Frente | Alcance | Cómo |
|---|---|---|
| Colas de Firestore | las 9 que existen | Scripts de sólo lectura contra la base, contando lo trabado **y** lo invisible |
| Recorrido visual | 30 páginas públicas × 2 tamaños (390 px y 1440 px) | Chrome real manejado desde Node: capturas, errores de consola, pedidos fallidos y desborde horizontal, medido **antes y después** de los cambios de la auditoría de seguridad |
| Envíos de punta a punta | consultas, inscripción a `intro27`, ebook, baja | Envíos reales en producción, siguiendo el dato hasta Firestore, la planilla y el mail. No el 200 del endpoint: el destino final |
| Formularios | los puntos de ingreso del sitio | Inventario de borrador, captcha, honeypot, validación y candado del botón |
| Métricas que ya existían | `metricas_suscribir` | Nadie las había leído. De ahí salió el hallazgo principal |

### Lo que esta auditoría NO cubre

- **El checkout con un pago real.** Completar una compra pide la tarjeta de
  Seba. Se verificó todo lo anterior al redirect y el comportamiento de los
  botones, pero no el cobro ni el webhook en vivo.
- **Que el mail del ebook llegue de verdad.** La sesión de Gmail expiró a mitad
  de la prueba. El alta sí quedó registrada.
- **El panel de la escuela** y **la calculadora**, por alcance.

---

## Hallazgos

### 1 · Una de cada tres personas que intenta suscribirse se va sin nada

El hallazgo principal, y salía de datos que ya estaban guardados.
`metricas_suscribir` existe justamente para responder esto —"no había forma de
saber si un problema le pasaba a cuatro personas o al 40%"— y nadie la había
mirado. Seis días, del 21 al 26 de noviembre:

```
23 intentos de persona (sin contar 1 bot)
   8  quedaron suscritas en el momento     33%
   5  fueron al carril de confirmación
   2  ya estaban
   8  SE FUERON SIN NADA                   35%
```

Los 8 que se fueron: **4 rechazados por el chequeo de MX del dominio** y **4
por el captcha** (2 de ellos desde el ebook).

No es un bug de una línea: es el costo real de las defensas, medido. Vale la
pena decidir a sabiendas si ese precio está bien, y hoy nadie lo sabía.

### 2 · Cuatro rechazos por MX que debían custodiarse y no están

De esos 4 rechazos por dominio sin correo, **`datos_sin_procesar` no tiene ni
un documento**. El código sí lo pide: `guardarLoQueDejo('dominio_sin_correo')`
en `functions/index.js`, y esa línea se agregó el **22/11**, tres días antes de
los dos rechazos del 25/11.

Y no es que el mecanismo esté roto: se disparó una custodia de prueba el 28/11
y **apareció al instante, con `bitacora: true`**. Así que o esos documentos se
borraron a mano desde el panel, o esa rama puntual no custodia. Hay que
mirarlo: es la regla principal del proyecto fallando en la práctica.

### 3 · El webhook de Mercado Pago se queda con el candado puesto

`mpWebhook` toma el candado de idempotencia (`pagoRef.create()`) y **después**
entrega el acceso y manda el mail. Si algo de ahí en adelante tira, el `catch`
contesta 500, Mercado Pago reintenta, y el reintento sale por `ALREADY_EXISTS`
con un "Pago ya procesado" que es mentira: **la persona pagó y no tiene el
curso**. No hay custodia en ese camino, sólo un `logger.error`, y no hay
alertas sobre los logs.

El arreglo ya existe en el mismo archivo. `exitoPaypal` custodia como grave con
`avisarSiempre` **y suelta el candado**, con un comentario que describe la
falla textualmente: *"sin soltarlo, el reintento de la persona sale por la rama
ALREADY_EXISTS y se pierde en silencio"*.

Lo mismo sin custodia en `verificarPagoMP`.

### 4 · Los botones de pago no tienen candado

Medido en producción: los 12+ botones de Mercado Pago y PayPal de
`/escuela/abierta/` están todos `disabled=false`, en los seis cursos, y el
código nunca los deshabilita — sólo muestra un overlay. **Tres clics generaron
seis llamadas a `crearPago` y tres preferencias de Mercado Pago.** Igual en
`/lilith/`, salvo el botón de MP del libro, que sí está protegido.

**No es cobro doble automático**: habría que pagar dos veces del lado de
Mercado Pago, y `pagos_procesados` es idempotente por pago. Lo que generan los
clics de más son órdenes duplicadas.

Pero el cobro doble **es alcanzable**: se paga la preferencia A, se vuelve con
"atrás", el bfcache apaga el overlay y la página se ve como recién cargada —sin
ninguna señal de que ya se inició un pago—, se hace clic de nuevo y se paga la
preferencia B. Dos cobros reales por un curso.

### 5 · Las horas de alta están en reloj de 12 horas, sin AM/PM

```
Node 22 / ICU 77
  toLocaleString('es-AR', {timeZone})  →  28/11/2026, 03:50:51   ← lo guardado
  la hora real en Córdoba era             15:50:51
  con hour12: false                   →  28/11/2026, 15:50:51   ← el arreglo
```

Afecta a `padron.alta` y a las filas que van a las planillas de Sheets (tres
lugares en `functions/index.js`). **No se puede distinguir las 3 de la mañana
de las 3 de la tarde.** Y hay una consecuencia de segundo orden: `fechaDeAlta()`
del panel parsea ese texto como 24 horas, así que **ordenar la planilla por
Alta ubica cualquier alta de la tarde como si fuera de la madrugada**.

El `CLAUDE.md` documenta el formato esperado como `25/11/2026, 14:30:05`, o sea
24 horas: es una regresión silenciosa, casi seguro por un cambio de ICU al
actualizar Node. En el navegador el mismo locale da 24 horas, por eso no se
nota probando en la consola.

### 6 · El buscador de lugares no entiende el país

| Lo que se escribe | Resultados |
|---|---|
| `Córdoba` | 8 — Córdoba, Argentina primero ✓ |
| `Rosario, Santa Fe` | 3 ✓ |
| `Córdoba, Argentina` | **0** |
| `Buenos Aires, Argentina` | **0** |
| `Montevideo, Uruguay` | **0** |

Ciudad + provincia anda; ciudad + **país** devuelve cero, porque `buscarLugar`
consulta GeoNames con `name_startsWith`, que matchea el nombre del lugar y no
el país.

Y es peor que un cero: el índice local matchea la palabra "Argentina" adentro
de otros nombres, así que la persona ve *Malvinas Argentinas, Villa Argentina,
La Argentina, Colonia La Argentina* (duplicada) y ninguna es la suya.
**Parece que anda y ofrece lugares equivocados.**

Pasa en los cinco lugares que importan: `/consultas/`, las cuatro
inscripciones y la calculadora. El campo es obligatorio y hay que elegir de la
lista, así que quien escribe el formato natural se traba.

Ninguna persona real quedó sin carta natal por esto: las tres cartas que no se
pudieron armar por falta de lugar resuelto son pruebas.

**Arreglado el 28/11/2026** con `sinPais()`, que saca del final de la búsqueda
sólo el país y nunca la provincia. Verificado en producción: "Córdoba,
Argentina" pasó de 0 a 8 resultados con Córdoba capital primera, y "Rosario,
Santa Fe" sigue dando 3.

Queda una rareza menor y **anterior** a esto, por si alguna vez molesta:
"Montevideo, Uruguay" devuelve primero un Montevideo de Santiago del Estero,
porque `PRIORIDAD_PAIS` pone a Argentina arriba de todo. Para quien nació en
Uruguay el suyo aparece, pero segundo.

### 7 · La alarma viaja por el canal que puede estar roto

`mails.js` corta sin tirar y sin marcar si faltan las credenciales de Gmail. El
resumen diario de `revisarPendientes` y el aviso de toda custodia salen por esa
misma cola. Y como el barrido no manda nada cuando no hay nada, **el silencio
se lee igual que "todo bien"**.

### 8 · Tres colas que nadie vigila

`revisarPendientes` barre seis colecciones. Quedan afuera:

- **`filas_planilla`** — `encolarFilaPlanilla` no escribe `escrito: null`
  explícito, y `where('escrito','==',null)` no matchea un campo ausente: una
  fila que agote los reintentos no la encuentra ninguna consulta. El arreglo
  está descripto al lado del agujero: `encolarPadron`, veinte líneas más abajo,
  **sí** lo escribe, con el comentario *"es por eso que `filas_planilla` hoy no
  se puede barrer así"*. Es una línea.
- **`inscripciones_pendientes` y `agenda_pedidos` con `pendiente: true`** — si
  `procesarPendiente` agota reintentos no hay fila, ni mail, ni padrón, ni
  aviso.
- **`brevo_contactos` sin `fallo`** — la consulta ordena por `fallo`, así que no
  ve el mail que no pasa `EMAIL_VALIDO` ni el caso de `BREVO_API_KEY` vacía.

Aparte, los `limit` de `contarPendientes` van **sin `orderBy`**: son los
primeros por hash. Y `espaciosLibres` y `revisarPendientes` corren los dos a
las 06:40 exactas.

### 9 · Rechazos que descartan lo que la persona escribió

Los peores: `registrarInscripcion` tira el formulario entero de diez campos
cuando falta un campo o llega una opción vieja desde una página cacheada; y
`guardarPedido` tira la dirección de envío **con el libro ya pagado** en tres
de sus cuatro rechazos, mostrando el mismo "Ocurrió un error" genérico para
todos.

También `suscribir` (captcha, mail inválido, typo), `emitirTitulo` (cuatro
caminos), `iniciarAgenda`, `registrarTransferencia` y `baja`.

Y `enviarCartaInscripcion` corre **sin retry**: el segundo `sendMail` va sin
red, y si tira, el documento queda en `enviado: null` para siempre.

### 10 · Prolijidad

- **41 páginas con `og:image` pero sin `twitter:card` ni `twitter:image`**,
  incluidas las cinco de `/formaciones/`, `/consultas/`, `/lilith/`, `/ebook/`
  y `/links/`.
- **`script.js` en cuatro estados a la vez**: `?v=29` en `/kit/`, `?v=30` en la
  home, `?v=31` en `/signos/` y **sin versión** en `/libros/` y las lunaciones.
  La auditoría de seguridad bajó el caché de los JS a mano a `max-age=3600`, lo
  que reduce bastante el daño. `signos.css` se sirve con dos query strings
  distintos, o sea doble descarga del mismo archivo.
- `tu-identidad-en-el-cielo/ebook/contenido.html` no tiene `<title>`, ni `lang`,
  ni `viewport`, ni OG, y se deploya: es un fragmento, va en `hosting.ignore`.
- Residuo del arranque del agendador (14/11): un pedido con forma de código
  viejo y dos documentos fantasma en `agenda_pedidos` que sólo tienen
  `filaPlanilla`.
- En `/carta-natal/` la primera pantalla del celular queda casi vacía: el
  título cae a media altura y debajo no hay nada hasta scrollear. Puede ser a
  propósito; queda como pregunta.

---

## Lo que se verificó sano

Vale tanto como los hallazgos, porque es lo que no hay que volver a mirar.

- **Las nueve colas estaban limpias.** Nada trabado, nada perdido. La bandeja
  de custodia tenía tres documentos y los tres eran pruebas resueltas.
- **El recorrido visual, impecable.** 30 páginas × 2 tamaños: cero desborde
  horizontal, cero errores de consola propios, cero assets 404. Las dos trampas
  de centrado del `CLAUDE.md` no muerden en ningún lado y el "Volver al inicio"
  de la `404` está bien centrado. Se corrió antes y después de los cambios de
  la auditoría de seguridad y el segundo salió **más limpio**.
- **`/consultas/` de punta a punta**: envío → fila en la planilla a los 4
  segundos → carta natal por mail a los 19 → aviso a Seba. Nada custodiado.
- **Inscripción a `intro27`**: fila en `padron` a los 3 segundos,
  `pendiente: false`, y el código de descuento inexistente guardado como
  `descuentoCodigo: "no validó"` sin cortar el envío, tal como está documentado.
- **`custodiar()` y la bitácora funcionan.** Era una duda abierta: el campo
  `bitacora` no estaba en ninguno de los documentos existentes. Una custodia de
  prueba del 28/11 quedó con `bitacora: true` y `bitacoraError: null`.
- **El borrador funciona**: `sbBorrador` recuperó un formulario a medio llenar.
- **Los botones de consultas, inscripción y suscripción sí se deshabilitan.**
- **El honeypot está bien oculto** (`left:-9999px`, `tabindex="-1"`,
  `autocomplete="off"`).
- **La baja con token inválido** da un mensaje claro, explica la causa probable
  (el enlace partido en dos renglones por el programa de correo), ofrece salida
  por mail y limpia la URL del historial.
- **No hay un solo enlace interno roto** en las 280 páginas, y ningún
  `og:image` apunta al `portada.webp` viejo.

---

## Falsos positivos descartados

Se anotan para que nadie los vuelva a levantar.

- **El sitemap existe.** `robots.txt` lo declara y no está en el repo, pero lo
  genera el workflow de deploy: contesta 200 con 24 KB.
- **`storage.rules` sin declarar en `firebase.json` no es un agujero.** Storage
  nunca se activó, no hay bucket, y declararlo rompería el deploy entero.
- **Los pedidos "a medias" del agendador no lo están.** `iniciarAgenda` crea
  los del enlace suelto con `origen: 'directo'` y sin campo `pendiente`.
- **`http2.mlstatic.com`** son sólo las imágenes del logo de Mercado Pago, que
  cubre `img-src https:`.
- **El botón de consultas sí se deshabilita.** Parecía que no porque el
  formulario no llegaba a enviarse por validación.
- **El honeypot sí lleva `aria-hidden`.** Está en el `div.campo-trampa` que lo
  envuelve, que es donde corresponde y cubre al input. Se había mirado el
  atributo en el input y no en el padre.

---

## Pendiente

**Datos de prueba:** ya se limpiaron. Los 15 documentos que dejaron las pruebas
de esta auditoría y la fila vieja de "Pepe Trueno" en `intro27` se borraron el
mismo 28/11, con `_borrar-prueba.js` (en las herramientas): lista de ids
exactos, nunca un patrón, y simulación antes de borrar. **No se tocó
`mails_salientes`**, que es el registro de envíos ya hechos.

**Sin probar, para la próxima:** el checkout con un pago real y la llegada del
mail del ebook.

**Lo que sigue abierto de esta auditoría:** los puntos 1, 2, 7, 8, 9 y 10 (el
35% que no se suscribe, las custodias de MX que faltan, la alarma que viaja por
la cola de mails, las dos colas que siguen sin vigilancia, los rechazos que
descartan lo escrito, y la prolijidad). Los puntos 3, 4, 5 y 6 se arreglaron y
están en vivo.

---

## Herramientas que quedaron

- `C:\dev\scratch\auditoria-frontend` — el arnés de Chrome manejado desde Node.
  `recorrer.js` recorre las 30 páginas en dos tamaños y junta capturas, errores
  de consola, pedidos fallidos y desborde; `abrir.js` deja un Chrome visible
  con puerto de depuración 9222 para reconectarse entre pasos. Los `probar-*.js`
  son los envíos de prueba.
- `C:\dev\herramientas-sebabru` — los `_auditar-*.js`, todos de sólo lectura,
  siguiendo la convención de los `_mirar-*.js` que ya estaban. El más útil para
  repetir es `_auditar-metricas.js`, que es el que contesta cuánta gente se está
  yendo sin suscribirse.
