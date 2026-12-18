# Precios según de dónde entra la persona

Idea anotada el 17/12/2026, para hacer más adelante. Salió de la pregunta
"¿podremos poner precios según la localización del IP o es muy bardo?", justo
después de pasar todos los precios en dólares a un tipo de cambio único de 1500
(commit `4f8d00c`).

La respuesta corta: hay **dos cosas distintas** acá adentro, y conviene no
mezclarlas. Una es barata y se puede hacer en una tarde. La otra es cara, y el
costo no está donde uno espera.

---

## 1. Ordenar los medios de pago según dónde está la persona

**Barato. Esto es lo que conviene hacer primero.**

Hoy las páginas de cursos muestran los tres medios con el mismo peso: Mercado
Pago, transferencia y PayPal. A quien entra desde España, los dos primeros no
le sirven; a quien entra desde Córdoba, el tercero le cobra de más por el
cambio.

### Cómo se sabe dónde está, sin pedirle el IP a nadie

```js
Intl.DateTimeFormat().resolvedOptions().timeZone
// => "America/Argentina/Cordoba"  o  "Europe/Madrid"
```

Una línea, cero pedidos de red, cero geolocalización, nada que pase por el
servidor. El navegador ya sabe su huso horario y lo dice sin preguntarle a
nadie. Para esto alcanza con mirar si arranca con `America/Argentina`.

Es mejor que el IP para este uso concreto por tres motivos: no agrega latencia,
no hay dato personal en juego (no hace falta ni mencionarlo en
`/privacidad/`), y no depende de que una function esté caliente.

### Qué haría

- Si el huso es argentino: Mercado Pago y transferencia primero, el precio en
  pesos como el número grande.
- Si no: PayPal primero, el precio en dólares como el número grande.
- **Los dos precios se siguen viendo siempre.** No se esconde nada: solo cambia
  cuál está arriba. Quien está de viaje, o quien tiene el huso mal configurado,
  no se queda sin poder pagar.

### Dónde tocar

- `public/escuela/abierta/index.html` — las 8 fichas de curso.
- `public/index.html` — los bloques de curso de la portada.
- `public/lilith/index.html` — tiene su propia maqueta de precios, con ids
  (`precio-mp-lilith`, `precio-trans-lilith`, `precio-pp-lilith`).
- `public/consultas/formulario.html`.

Conviene que sea **un solo script** (algo como `public/medio-de-pago.js`) que
reordene por clase, y no cuatro copias de la misma lógica. Acordate de que los
JS escritos a mano se cachean 1 hora y hay que subirle el `?v=` al cambiarlo.

**No toca `PRECIOS` ni ninguna function.** Es solo presentación.

---

## 2. Cobrar un precio distinto según el país

**Esto sí es caro, y el cuello de botella no es la geolocalización.**

### Lo que ya está resuelto (la buena noticia)

La arquitectura aguanta. El precio **ya lo decide el servidor**, nunca el
navegador: sale de `PRECIOS` en `functions/index.js:69` y lo leen tres
functions, `crearPago` (Mercado Pago), `crearPagoPaypal` y
`registrarTransferencia`. Y ya existe `ipDelPedido()`, probada y con la trampa
del `x-forwarded-for` documentada.

O sea que un precio por región sería una tabla más en `PRECIOS` y resolver la
región en esos tres lugares. Eso es trabajo de una tarde.

### Lo que no está resuelto (el problema de verdad)

**El precio está escrito a mano en 24 lugares del HTML**, repartidos en cinco
archivos. Para que varíe por país tiene que dejar de ser texto fijo, y hay dos
caminos, los dos con costo:

- **Inyectarlo con JavaScript al cargar.** El precio parpadea o aparece tarde
  — y es justo el número que la persona vino a ver. Se puede tapar con un
  espacio reservado, pero queda peor que lo que hay hoy.
- **Generar las páginas desde una plantilla**, como ya se hace con las 196 de
  `/carta-natal/` y con `/kit/NN/`. Es lo correcto, y es un refactor de las
  páginas de curso, no una función nueva.

Ese refactor **es el trabajo**. La parte geográfica es casi gratis al lado.

### Y Firebase Hosting no te dice el país

- Hosting sirve archivos estáticos desde el CDN. No hay header de país.
- Si hubiera **Cloudflare adelante**, mandaría `CF-IPCountry` gratis en cada
  pedido, y esto sería trivial. No lo hay.
- Desde Hosting la única salida es preguntarle a una function, y una function
  fría tarda ~4 segundos (medido; ver `project_formularios_velocidad`). Para el
  número principal de la página, eso no sirve.
- Un *rewrite* de la página entera a una function resolvería el país del lado
  del servidor, pero mata el caché del CDN, que es el motivo por el que el
  sitio es rápido.

### El IP se cambia con un VPN en diez segundos

Si la diferencia entre regiones es grande, quien quiera pagar menos va a pagar
menos. **Eso no es un argumento para no hacerlo** — Netflix y Spotify viven con
eso — pero sí significa que es un gesto comercial y no un control. Si alguna
vez se hace, no hay que ponerle encima ninguna verificación: no vale la pena.

---

## Qué haría yo, y en qué orden

1. **Ahora: el punto 1.** El truco del huso horario para ordenar los medios de
   pago. Barato, sin riesgo, sin tocar precios, y resuelve el 90% de la
   molestia real (alguien en el exterior que no encuentra cómo pagar).
2. **Después, con datos en la mano: medir.** Ya hay atribución y medición
   andando desde el 16/12/2026 (`project_atribucion_medicion`). Si aparecen
   ventas que se caen desde un país concreto, ahí el precio regional se
   justifica con un número y no con una intuición.
3. **Recién entonces: el punto 2**, y empezando por sacar los precios del HTML,
   que es el trabajo de verdad.

## Si algún día se hace el punto 2

Dos cosas para no olvidarse, porque son las que romperían algo en silencio:

- **La región la resuelve el servidor en las tres functions, no en una.** Si
  `crearPago` la resuelve y `registrarTransferencia` no, la misma persona ve un
  precio por Mercado Pago y otro por transferencia.
- **El precio que se muestra y el que se cobra tienen que salir del mismo
  lugar.** Hoy no salen: el HTML tiene su copia a mano y por eso cambiar un
  precio es tocar cinco archivos más `PRECIOS`. Mientras siga así, cualquier
  cosa que multiplique los precios (por región, por moneda, por promoción)
  multiplica también las chances de que la página diga una cosa y el checkout
  cobre otra.
