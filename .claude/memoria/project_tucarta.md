---
name: project-tucarta
description: "Calculadora de cartas sebabru.com/cartas: repo público aparte en C:\\dev\\tucarta (AGPL), cómo se publica, estado (v1.22.0) y pendientes"
metadata:
  node_type: memory
  type: project
  originSessionId: d467b80e-effc-4f39-a2b3-4091d119e170
  modified: 2026-11-17T00:00:00.000Z
---

La calculadora vive en `C:\dev\tucarta` (fuera de Drive), repo público github.com/sebruz-lab/tucarta (AGPL por Swiss Ephemeris). Su CLAUDE.md tiene la consigna y la arquitectura.

**Why:** el código no puede mezclarse con el sitio privado (login, compras); se integra copiando su build en el deploy de [[reference-github-repo]].

## El instructivo — v1.27.1, EN VIVO (11/12/2026)

`/cartas/instructivo/`: catorce partes, una por tema, que se abren de a una.
Cada una tiene su **clip**, que no es un video: son capturas reales de la
calculadora (152 `.webp`, 12 MB) con un cursor dibujado encima. Las graba
`grabar.js`, que vive **fuera del repo**, en
`C:\dev\herramientas-sebabru\instructivo\` con su LEEME (antes estaba en
`C:\dev\scratch`, que es desechable). **Cuando la calculadora cambia se
regraba la parte, no se edita la captura.** Se graban sin sesion y con cartas
inventadas: con sesion, la parte de Mis cartas publicaria cartas de verdad.

Los 12 MB van **afuera de la precarga del service worker**, y hace falta
`navigateFallbackDenylist` con `(\/|$)`: sin eso toda navegacion bajo
`/cartas/` cae en la app y esa URL devuelve la calculadora.

Desde la app se llega por tres caminos: el menu de la marca, una **(i) al lado
del titulo** ("¿Querés aprender a usarla?", que lleva al instructivo entero), y
una **(i) al lado del desplegable de vistas**: una sola para las 21, con `AYUDA_DE_VISTA` diciendo
que texto de `INFOS` le toca a cada una. El renglon "Ver el paso a paso" lo
agrega la ventana con `PARTE_DEL_INSTRUCTIVO`, no cada texto. Otras cuatro (i)
en Mis cartas, Ajustes, Animar y la barra de la rueda. `selectores.test.js`
cuida que ninguna quede huerfana ni apunte a una parte que no existe.

## Las 14 posiciones con enlace a /carta-natal/ — v1.23.0, EN VIVO (22/11/2026)

**Como se publica, que es lo que mas se olvida:** la release la dispara un **tag
`v*`** en el repo de tucarta; un push a `main` **no publica nada**. Despues, en
el repo del sitio, `tucarta.version` a la version nueva y push a `main`. Y hay
que esperar que el artefacto exista antes de cambiar `tucarta.version`: el
deploy hace `curl -sSfL` del `.tar.gz` y **falla si todavia da 404**.

Cada posicion de la carta es un `<details>` con el texto de Seba y el enlace a
la pagina donde vive. Eran 3 (Sol, Luna, Asc) expandidas con un solo enlace
generico a la madre; ahora son **14**, y el texto se pide **al abrir cada una**.

**Las dos trampas, que estan en `ui/interp.js` con test propio:**

1. **Cuatro id del motor no son los del sitio:** `luna` -> `/lunas/` (plural),
   `asc` -> `/ascendente/`, `nodo` -> `/nodonorte/`, y **`lilith` ->
   `/lunanegra/`, NO `/lilith/`** (en el sitio eso es la pagina del libro y el
   seminario). Ver [[reference_slugs_aulas]], que es el mismo par de nombres.
2. **Los nombres de los textos colisionan entre carpetas:**
   `/textos/sol-aries.json` (largo) y `/textos/signos/sol-aries.json` (corto)
   son textos **distintos con el mismo nombre**. La clave de la cache es la ruta
   entera; con el id pelado el Sol se quedaba con el primero que llegara.

**Lo que no hay que romper:** el texto entra por `fetch`, nunca escrito en el
HTML. `/textos/` esta en `Disallow` a proposito, asi que no hay una segunda
copia compitiendo con las 196 paginas de [[project_paginas_textos]]. Si
`dist/index.html` alguna vez trae texto de interpretacion, volver atras.

La bajada del desplegable de afuera es **"Aprende mas sobre tu carta"**, de Seba.

`INCLUIR_CASAS` esta en `false`: faltan 36 textos (las 12 casas en capricornio,
acuario y piscis). Es lo unico que falta para encenderlas.

El clic manda `carta_natal_abierta` a GA4. Ver la seccion 14 de `PLAN-SEO.md`.

## Estado: v1.22.0 en vivo (2026-11-17)

**La version en vivo y que trajo cada release estan en `notas/pendientes.md`
del repo de tucarta**, que se actualiza en el mismo commit: leer ese archivo
antes de dar por buena cualquier version que diga esta memoria. Lo de abajo es
el detalle hasta la v1.17.2.

- **Vista "Carta Natal + lunación"** (`engine/lunaciones.js`): la luna nueva o llena más cercana en el tiempo, dibujada afuera de la natal con **solo el Sol y la Luna**, y abajo "Esta Luna nueva cae en tu casa N" con link a /lunanueva o /lunallena. Enlace directo `/cartas/#vista=lunacion`, que sirve para cualquier vista (también `#carta=...&vista=...`).
- **Otros puntos** (en ajustes): Ceres, Palas, Juno, Vesta, Sedna, Eris, Nodo Sur, Tierra y Parte de Fortuna, apagados por defecto. Los cuatro asteroides salen de `seas_18.se1`; Sedna y Eris traen su efeméride (`ui/public/ephe/se90377.se1` y `s136199.se1`), que se baja al prenderlas y no va en la precarga.
- **Husos de todo el mundo**: de 23 zonas a 544, una por archivo en `ui/public/husos/`, 1,5 KB cada una, bajadas a pedido. `time/zonas.json` es ahora sólo el índice (9 KB) y `time/archivo.js` tiene el nombre de archivo de cada zona, compartido por el generador y el runtime. `npm run zonas` compara cada zona contra Intl y **descarta la que no coincide**: quedan 53 afuera (Rusia y Asia central), que siguen resolviéndose con Intl como antes.
- **Puntos aspectados**: se elige qué puntos entran en los aspectos. Ascendente y Medio Cielo disponibles pero sin marcar (Seba no los aspecta).
- Menú de ajustes: Fondo, Sistema de casas, Otros puntos, Aspectos (con Aspectos a considerar / Puntos aspectados / Orbes) y Progresiones.
- La marca "Seba Bru" abre el menú del sitio; se fueron las tres rayas.
- Ajustes y pantalla completa van al pie de la esquina derecha; en pantalla completa queda sólo el de ajustes.
- El huso dice sólo "UTC−3" con un engranaje al lado: **se sacó la ADVERTENCIA y el "con/sin horario de verano"**, que desconcertaba hasta a quien sabe.

**How to apply:**
- Publicar: commit + etiqueta vX.Y.Z en tucarta (el workflow release.yml arma `tucarta-dist.tar.gz`), esperar la release, cambiar `tucarta.version` en el sitio, commit y push ([[feedback-deploy-requiere-commit]]). Seba pide juntar cambios y publicar solo cuando da el OK; mientras, versión local con `npm run preview` y pasarle el link (le gusta revisar ahí antes de publicar).
- **Verificar el deploy buscando contenido nuevo, nunca un 200**: ver [[verificar-deploy-de-verdad]]. En noviembre de 2026 un hook de predeploy roto dejó el sitio sin publicar dos días y no se notó porque `/cartas/` seguía respondiendo 200 con la versión vieja.
- El workflow de release corre con **Node 20** y la máquina de Seba con Node 22: `tests/zonas.test.js` saltea la comparación con Intl si el ICU no trae la misma tzdata que los datos. Si se quita ese guard, la release falla con las 544 zonas.
- Reglas de Firestore: `firebase deploy --only firestore` (con `firestore:rules` no sube nada). Van ANTES que la versión nueva cuando se agrega un campo a las cartas guardadas (si no, falla el guardado).
- Funciones: el clasificador de permisos no deja a Claude correr `firebase deploy --only functions:...`; Seba lo corre a mano, en cmd (no PowerShell): `set FUNCTIONS_DISCOVERY_TIMEOUT=120` y despues el deploy (desde Drive la carga tarda mas de 10 s). En functions/ npm install falla sobre Drive (EBADF): instalar en una carpeta temporal y copiar package.json y package-lock.json. Deploys de produccion (firestore, push) solo con OK explicito de Seba.
- **`public/cartas/` nunca se arma localmente** (2026-11-01, error real): esa carpeta esta en `.gitignore` adrede, el punto es que el build de tucarta no viva en Drive. Bajarla/extraerla a mano ahi (para despues correr `firebase deploy --only hosting` local) la sincroniza a Drive igual aunque no se commitee, y ademas falla en Windows (el dataset de lugares trae un archivo `prn.json` -- PRN es nombre reservado de Windows, tar lo revienta). El `tucarta-dist.tar.gz` se baja y extrae SOLO en el runner de GitHub Actions (`firebase-hosting-merge.yml`, Linux) como parte del push normal. Si hace falta mandar hosting ya (sin esperar el workflow), usar un deploy de preview channel o esperar el Action -- nunca craftear `public/cartas/` local.
- v1.8.2 LIVE (2026-11-03): fecha a DD/MM/AAAA desde cualquier forma (Seba: "llegar a DD/MM/AAAA en base a cualquier cascotazo"): ui/fecha.js (normalizarFecha mientras se escribe, completarFecha al salir; tests/fecha.test.js). El formulario /tu-identidad-en-el-cielo lleva una COPIA inline de esas funciones: si cambian en tucarta, cambiarlas alla tambien.
- v1.8.0 LIVE (2026-11-01): Efemérides gráficas (vista sin rueda, engine/efemerides.js + ui/efemerides.js): módulo 30/45/90, 1-2-5 años con ‹‹ ››, en tránsito por defecto Luna Negra, Nodo y Júpiter a Plutón (elegibles; sin Luna), todos los puntos natales; cruces = aspecto exacto con su glifo (conjunción en negro), línea por grado (cada 5° más oscura), lectura de fecha y grado con el mouse, tocar un aspecto -> detalle y "Ver en la rueda"; pantalla completa (solo el gráfico), descargar imagen (apaisada), imprimir A4 apaisada. Lo elegido se guarda en localStorage tucarta:efemerides.
- Plan de Seba: dejar Solar Fire y usar la calculadora para su trabajo diario. Próximo: sinastría y carta compuesta (con eso cubre lo que más usa). Más adelante, separar la calculadora en dos: público general y astrólogxs (con cuenta).
- v1.7.1 LIVE (2026-11-01): modo `/cartas/#hoja=<base64url>` (la carta natal lista para imprimir; avisa con window.hojaLista). Lo usa `enviarCartaInscripcion` (2nd gen, Firestore trigger en envios_carta de la base cursos, 2GiB): abre la hoja en Chrome (@sparticuz/chromium + puppeteer-core), la imprime a PDF y manda a quien se inscribe la confirmacion con su carta (texto en FORMULARIOS_INSCRIPCION.confirmacion; pago: escribirle a Clari +5493544584122). Sin carta o si falla el PDF, sale sin adjunto y avisa a Seba.
- `/cartas/buscador-lugares.js` (sin hash) exporta el buscador de lugares para otras páginas del sitio; se importa con `?v=<versión>` por la caché de 30 días del JS.
- v1.7.0 LIVE (2026-11-01): pantalla completa (botón sobre el MC, panel a la derecha / menú arriba en el celular con las vistas y "Mis cartas"; la vista cambia al pasar el mouse), nombre en la esquina, imprimir en A4 vertical (fichas como Solar Fire: hora+UTC, lugar+coordenadas, Geocéntrica/Tropical/casas/Nodo real; rueda sin fondo; sin encabezados del navegador), buscador de Mis cartas que salta (apellido, errores de tipeo), campo `grupo` en las cartas (etiqueta y filtro), importar planilla CSV solo admins, RS por defecto la del cumpleaños más cercano, menú "Mi cuenta" (Administrar / Salir).
- v1.8.3 (2026-11-03): /cartas/#carta=<base64url> abre esa carta con los textos desplegados; lo usa la calculadora incrustada al final de /tu-identidad-en-el-cielo (abre la carta en pestaña nueva). Formulario: campo modalidad (Presencial/Online, al final de la planilla), avisos de inscripcion a info@sebabru.com (AVISOS_INSCRIPCION en functions/index.js), confirmacion con Zoom (online) o "pedile a Clari como llegar" +5493544559877 (presencial).
- Formulario /tu-identidad-en-el-cielo (sitio): lugar con el buscador de la calculadora, fecha DD/MM/AAAA, todo obligatorio; `registrarInscripcion` guarda la carta en tucarta_usuarios/{uid de sebruz@gmail.com}/cartas con grupo "Tu identidad en el cielo" (y sigue la fila en la planilla + mail). Para formularios nuevos: `carta: { para, grupo }` en FORMULARIOS_INSCRIPCION.
- v1.6.0 (2026-11-01): importar Solar Fire (.txt/.dat; el archivo no trae el tipo de carta: se deduce), tipo de carta, comunidad al final, menú hamburguesa. Seba probó los grados de cúspide junto a los números de casa y no le gustó: van junto al zodíaco.
- Validado contra Solar Fire: natal (5 cartas), revolución 2026 (Solar Fire usa ΔT 87 s para 2026; el medido es ~69 s, por eso su instante queda 18 s antes) y progresada 2026.
- Colores de aspectos: tensos #e30613, armónicos y semisextil #3434f4, quincuncio #009640.
- v1.22.0 LIVE (2026-11-17): dos arreglos de la rueda. **El orden zodiacal manda**: `ubicarColumnas` acomoda las columnas casa por casa, y una casa cargada desborda su cuspide; ese desborde le pasaba por encima al planeta vecino y lo dibujaba antes que el (Mercurio antes que Saturno en una superposicion). `repartir` recibe ahora un tercer argumento opcional con las longitudes reales, y ordena y corta el circulo por esas: el desborde empuja al vecino en vez de cruzarlo. Sin ese argumento se comporta igual que antes, asi que el anillo de transitos no se toco. Y **el anillo de afuera usa el espacio que quedo libre** cuando los numeros de casa se mudaron a la cajita (v1.19.0): `COLUMNA_EXTERNA` paso a `{glifo:14, grado:28, signo:40, minuto:52, retroPaso:62}`, el glifo sube hasta debajo de los numeros y la R baja a su propia fila. `retroPaso` es 62 y no 64 porque el codo de la cuspide quebrada sale 3 por debajo de la R, y con 64 cae adentro de la carta de adentro (el borde esta en 182,3).
- v1.21.0 LIVE (2026-11-16): **las dos lunas nuevas progresadas** (`engine/lunacionProgresada.js`), pre-natal y actual, las dos rueda sola y sin pedir fecha. La cuenta reusa `lunacionesEntre` en tiempo progresado, porque las posiciones progresadas de una fecha son las **reales** del día `jdNatal + (T - jdNatal) / ANIO_TROPICO`. Quien tiene menos de 29 años y medio ve la misma carta en las dos vistas, y la página lo dice. Progresar hacia atrás destapó dos signos mal en `progressions.js` (`norm` → `dif`), que con edades normales no cambian nada. Además: instalar sale de una ventana que se abre desde la cabecera, la esquina y la barra; compartir vuelve a ser un botón con la descarga adentro de `#ventana-anexo`; y **el enlace que abre la carta ya calculada** (`enlaceDeCarta`, el codificador de `#carta=`), que va solo si la persona prende la casilla porque lleva los datos de nacimiento. Trampa: el lector es `/^#(hoja|carta)=([A-Za-z0-9_-]+)/`, así que el base64url va **sin el relleno `=`**. Y el enlace a `/carta-natal/` al lado de las interpretaciones.
- Pendiente: estilos gráficos elegibles por la persona, formulario de consultas (mandar la carta por mail con el link de Zoom), Seba no confirmó la prueba del guardado de cartas en la nube con su cuenta.

## Se instala y anda sin internet (desde v1.14.0, 2026-11-06)

La calculadora es una PWA: un service worker precarga la app (1,1 MB con el
motor WASM, las efemérides y las fuentes) pero **no** el índice de lugares
(6.751 archivos, 33 MB), que se guarda a medida que se usa; hay un botón
"Guardar los lugares para usar sin internet" que los baja todos.

Las cartas de la cuenta pasan por `ui/sincro.js`: se leen de una copia local y
lo que se guarda o borra sin conexión se aplica al volver. **No se usa el SDK
de Firebase** (son 250 KB y el proyecto lee Firestore por REST a propósito);
entre dos versiones de una carta gana la última guardada.

**Sin verificar todavía**: que la app abra realmente con la red caída. El
Chrome de esta máquina no soporta el modo offline del protocolo, así que solo
se comprobó que el service worker se registra y precarga.
