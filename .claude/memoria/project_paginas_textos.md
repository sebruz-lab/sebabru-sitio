---
name: project_paginas_textos
description: "Las 196 paginas de /carta-natal/ son generadas desde Firestore (dos colecciones), no se editan a mano; la madre rediseñada en estaciones el 19/11/2026"
metadata:
  node_type: memory
  type: project
  originSessionId: abee103f-add3-4528-b0f3-b06341948de1
  modified: 2026-11-15T23:18:26.151Z
---

Commiteado el 2026-11-15 (`d1c59d7` y `2bf6afd`), **sin pushear todavia**: el push quedo
pendiente de Seba. Hasta que se pushee, el sitio en vivo sigue con las 39
paginas viejas en la raiz.

`/carta-natal/` junta todo lo que antes vivia suelto en la raiz, mas 157
paginas nuevas. 196 paginas en total:

- `/carta-natal/` — la pagina madre, 15 tarjetas. Es la unica que puede
  competir por "carta natal" y la que reparte enlaces internos.
- `/carta-natal/sol/<signo>/`, `/lunas/`, `/ascendente/` — los 36 textos
  largos de la calculadora (`tucarta_textos`, 16.700 palabras). Antes
  estaban en `/sol/`, `/lunas/` y `/ascendente/`, en la raiz.
- `/carta-natal/<planeta>/<signo>/` — Mercurio, Venus, Marte, Jupiter,
  Saturno, Quiron, Urano, Neptuno, Pluton, Nodo Norte y Luna Negra.
- `/carta-natal/casas/casa-N/` — las 12 casas, cada pagina con los 12
  signos adentro (los textos son de 60 a 250 palabras: 12 paginas de 1.200
  valen mas que 144 de cien).

**Se mudo sin 301** (decision de Seba): las 39 tenian dos dias de vida y no
habian acumulado nada. Las URLs viejas quedan en 404 a proposito.

**Dos colecciones de Firestore, dos familias de texto.** Ojo con los ids
parecidos:

- `tucarta_textos/{sol,luna,asc}-<signo>` — los 36 **largos**, los que lee la
  calculadora. Se editan en el admin o con `textos.js`.
- `carta_textos/<punto>-<signo>` — los **200** que salieron de los acordeones
  de `/signos/` (36.600 palabras). Se editan con `textos-puntos.js`. Incluye
  `sol-<signo>` y `luna-<signo>` **cortos**, que no son pagina de nadie: se
  ven solo en el acordeon de `/signos/`. Para las paginas, el largo gana.
- `casa1-<signo>` sale del bloque que seis de los ocho signos llaman
  "Ascendente" (es la cuspide de la casa 1). Solo Aries y Libra lo tenian
  etiquetado "Casa 1".

**El HTML es generado: no se edita a mano.** Lo escribe
`C:\dev\herramientas-sebabru\paginas-textos.js` leyendo las dos colecciones.
Seco por defecto, `--confirmar` para escribir. Si cambia un texto, hay que
**volver a correr el script y commitear**. `BASE = 'carta-natal'` mueve las
196 paginas de una vez.

**Los 4 signos sin escribir** (sagitario, capricornio, acuario, piscis) tienen
pagina diciendo que el texto esta en proceso. Le avise a Seba que 44 paginas
vacias es la señal mas cara que puede mandar un sitio con 159 clics en 3
meses; eligio publicarlas igual. No declaran `Article` en el JSON-LD. Cuando
escriba el texto, se corre `textos-puntos.js` y despues `paginas-textos.js`.

**`/signos/` carga el texto por JSON, y eso es a proposito.** Los acordeones
ya no traen el texto en el HTML: `public/signos/textos.js` lo pide a
`/textos/signos/<id>.json`. `robots.txt` tiene `Disallow: /textos/`, asi que
Googlebot no lo puede bajar y cada texto tiene **una sola URL rastreable**
(la de `/carta-natal/`); sin esto habria 184 textos duplicados en dos URLs
del sitio compitiendo por la misma consulta. La persona los lee completos sin
irse. Si algun dia se saca ese Disallow, vuelve el duplicado.

**Dos decisiones que conviene no revertir sin pensarlo:**

1. Las **195 hijas** de `/carta-natal/` son HTML plano, sin fetch. El texto
   tiene que estar en la respuesta. (Lo contrario de `/signos/`, y por la
   misma razon: ahi el texto NO tiene que estar en la respuesta.) **La
   madre es la excepcion**, ver abajo.
2. Usan `public/textos.css` (7 KB) en lugar de `style.css` (84 KB). Llegan de
   Google en frio y casi siempre desde un telefono.

**Las bajadas de los puntos nuevos van vacias** (decision de Seba,
2026-11-15): las 24 lineas que describian cada planeta y cada casa las habia
escrito yo, y las va a escribir el cuando procese los textos de las clases.
Sin bajada, la pagina no saca un `content=""` vacio: no van los tres meta de
descripcion, ni el parrafo, ni la `description` del JSON-LD. Poner la bajada
en `PUNTOS_CORTOS`, `CASAS`, `CASAS_INDICE` o `MADRE` es lo unico que hace
falta. Las tres del Sol, la Luna y el Ascendente siguen como estaban.

## La madre rediseñada (2026-11-19, en vivo, commit `0689de6`)

`/carta-natal/` dejo de ser una lista plana: ahora abre con el titulo solo y
a los 5 segundos **o** al primer scroll aparecen las cuatro estaciones (el
"Deslizá" sale 5 segundos despues de eso, y solo si la persona no se movio).
Los quince puntos son una grilla de glifo + nombre, de a 3 en compu y 1 en
celular, y cada uno se despliega con sus doce signos.

- **Los glifos de los puntos salen de un sprite inline** que genera
  `glifos-puntos.mjs` (herramientas-sebabru) leyendo `PUNTOS` de
  `C:/dev/tucarta/ui/glyphs.js`. Trece tienen dibujo; `nodo` y `lilith` se
  llaman `nodonorte` y `lunanegra` en el sitio. **El Ascendente y las casas
  no tienen dibujo** y van con letras, **AC** y **CASAS** (decision de Seba).
  Ojo: `glyphs.js` hace `Object.assign(PUNTOS, PUNTOS_OPCIONALES)`, asi que
  recorrer `PUNTOS` trae tambien los asteroides; por eso la lista es
  explicita.
- **El primer parrafo de cada signo entra por fetch** desde
  `/textos/punto-<id>.json` (14 archivos, las casas no tienen). Es la misma
  metodologia de los acordeones de `/signos/` y por la misma razon: el texto
  no puede estar en el HTML de la madre o competiria contra las 196 hojas.
  **Los 180 enlaces SI estan escritos en el HTML**: son los que llevan a
  Google a las hojas.
- **Primer parrafo y no texto completo**, a proposito: es la opcion
  reversible. Si el export de Search Console de diciembre dice que las hojas
  de ~316 palabras son demasiado finas, se cambia `entrada` por el texto
  entero en el generador y se corre de nuevo. Los eventos de GA4
  `lectura_punto` y `lectura_signo` son para decidir eso con datos.
- **Sin JavaScript la pagina es la lista entera.** Un script inline del
  `<head>` pone `class="estaciones"` en `<html>` solo si hay JS y no hay
  `prefers-reduced-motion`, y la saca el mismo si `madre.js` no arranco. Nada
  se esconde con `display:none`: el espacio queda reservado y no salta nada.
- `madre.css` y `madre.js` **los carga solo la madre**; las 195 hijas siguen
  con `textos.css` sola. La madre paso de 16 a 104 KB de HTML (10,7 KB
  servidos con brotli).
- **Falta medir con PageSpeed**: el 19/11 la cuota de la API publica estaba
  agotada. La linea de base antes del cambio era 96/100 y LCP 0,8 s.

El plan completo, con lo que quedo descartado, esta en `PLAN-RULETA.md` del
repo (la rueda giratoria quedo para un prototipo con `noindex`).

Entran al sitio desde el pie de la home, desde `/signos/` y desde la cabecera
de las propias 196. Cada una mide con `data-ga="clic_calculadora"` y
`data-ga="clic_curso"` (ver `medicion.js`).

**Lo que falta:** que `/cartas` enlace a `/carta-natal/` ([[project_tucarta]],
otro repo y otro deploy), y completar los 4 signos.

Relacionado: [[project_seo_linea_base]], [[reference_slugs_aulas]],
[[feedback_deploy_requiere_commit]].

## Las funciones de los puntos (2026-11-19, en vivo, commit `073764e`)

Cada punto tiene un texto de **funcion** —que hace ese punto en la carta,
sacado de la clase donde Seba lo desarrolla— que abre
`/carta-natal/<punto>/` y da su meta description. Vive en
`carta_textos/<punto>-funcion`, al lado de los 200 de punto en signo.

**El master es el del sitio: `public/textos/funciones/<punto>.json`.** Ahi es
donde Seba corrige, y por eso gana sobre Firestore. Antes los borradores
salian de `C:/dev/whisper-clases/salida`, que es de donde vienen recien
desgrabados; una vez corregidos, la version buena es la publicada.
`funciones-subir.js` (herramientas-sebabru) barre esa carpeta, imprime
`NUEVO` / `CAMBIA` / `igual` **con el cierre viejo y el nuevo lado a lado**, y
solo escribe con `--confirmar`. Ese diff no es decorativo: fue lo que mostro
que tres textos ya subidos tenian una correccion posterior de Seba (Quiron
"nos abre al mundo", Neptuno "solo nos entregamos", Urano contando el tercer
momento en vez de nombrar el ritornello). Nadie lee los JSON en runtime: el
HTML lo arma `paginas-textos.js` desde Firestore.

Son **13**: sol, luna, mercurio, venus, marte, jupiter, saturno, quiron,
urano, neptuno, pluton, nodonorte, lunanegra. **Faltan dos y esta bien que
falten**: el Ascendente (es la cuspide de la casa 1, no un punto con funcion
propia) y las casas, que todavia no estan escritas. Decision de Seba: no se
anuncia nada, ni un "proximamente"; cuando el texto exista se sube y aparece
solo.

**`porCasa()` ahora acepta el signo opcional.** La leyenda "Si queres saber
mas sobre este punto en tu carta..." vivia solo en las 168 hojas y no en los
indices, que son justo la pagina a la que llega quien busca el punto sin
signo. Con signo (las hojas) ese signo va en negrita y sin enlace, porque
seria un enlace a si misma; sin signo (los 13 indices) los doce van como
enlace. La sigue salteando el Ascendente por la guarda `punto.mio`.

## Dos arreglos del generador (19/11/2026, de noche)

- **Los acordeones de `/signos/` caen al texto largo si falta el corto.**
  `/signos/sagitario/` pedia `sol-sagitario.json` y `luna-sagitario.json` y los
  dos daban 404: esos cortos nunca se escribieron, y el acordeon abria vacio.
  Ahora, donde no hay corto en `carta_textos`, `paginas-textos.js` escribe el
  largo de `tucarta_textos`. No duplica nada para Google (`/textos/` esta en
  Disallow). **Si algun dia aparece el corto, gana el corto**: la condicion
  mira primero `cortos[id]`.
- **`casa1` no tiene funcion propia y nunca la va a tener**: es la del
  Ascendente. Su pagina usa `asc-funcion` **solo para la meta description**; el
  cuerpo sigue sin ese texto a proposito, porque es el cuerpo de
  `/carta-natal/ascendente/`.

**Lo unico que falta de bajadas en `/carta-natal/`** es la del indice
`/carta-natal/casas/` (`CASAS_INDICE.bajada`, hoy `''`): no hay un texto de
"las casas en general" del que sacarla, la tiene que escribir Seba.

**Lo unico que falta de textos** son los 36 de las 12 casas en capricornio,
acuario y piscis. Para encontrarlos, el grep es
`todav&iacute;a no est&aacute; escrito`, **no** "en proceso": esa frase vieja
ya no existe y buscarla da cero.
