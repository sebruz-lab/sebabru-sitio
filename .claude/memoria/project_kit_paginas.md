---
name: project_kit_paginas
description: Cada episodio del Kit estrena su pagina /kit/NN/ desde el borrador del mailing; /kit/ es la madre
metadata:
  type: project
---

**En vivo desde el 20/11/2026.** El podcast iba por el episodio 69 y el sitio
tenia **una sola pagina** para todo: `/kit/`, congelada en el **Kit 19** (julio
de 2025) mientras el podcast seguia. Todo el contenido tematico semanal vivia
en YouTube y Spotify, o sea afuera del sitio.

Se resolvio como las lunaciones: **una URL por entrega, la madre de indice.**

- `/kit/` madre: el formulario de suscripcion, los dos reproductores del show y
  el listado de episodios entre `<!-- LISTADO-KIT:inicio -->` y `:fin`.
  **Sigue en 200**, asi que no hizo falta ningun 301.
- `/kit/19/` el Kit 19 entero, las 12 casas incluidas. El iman de altas no se
  perdio.
- `/kit/69/` generado del borrador del mailing.

**La plantilla es el programa arriba y el texto abajo** (30/11/2026). Cada
`/kit/NN/` abre con dos tarjetas, YouTube y Spotify, y recien despues va el
texto. Son el facade que ya existia (`.yt-facade` en `style.css` y
`script.js`): miniatura con boton de play, y el iframe de verdad recien al
primer clic, asi que la pagina no carga el megabyte de YouTube mas el de
Spotify de entrada.

- **Los dos ids salen solos del borrador**, de la misma linea `Escuchalo en
  [Spotify](...) o miralo en [YouTube](...).` que el script ya parseaba y solo
  pintaba como texto. Un episodio nuevo trae su reproductor sin trabajo extra.
- **La miniatura se pide derecho a `i.ytimg.com/vi/<id>/sddefault.jpg`**, sin
  copiar ningun jpg al repo, y es **la misma en las dos tarjetas**: es el mismo
  episodio, se distinguen por el titulo y por el color del play. Si YouTube no
  contesta queda el fondo negro con el boton, no se rompe nada.
- El parrafo "Escuchalo en..." **se queda**: es la unica forma de abrir el
  episodio en la app.
- **El Kit 19 quedo afuera** a proposito: esta escrito a mano, con otra
  estructura y sin borrador.

**La grilla es `.kit-players`, en `style.css`.** La madre pedia dos columnas
con `.layout-wrapper-special`, una clase que **solo vive en
`libros/style.css`** y que `/kit/` no carga: ahi no aplicaba nada y sus dos
tarjetas quedaban apiladas tambien en escritorio (y le faltaba un `</div>`).
Las dos cosas quedaron arregladas. **No reusar `.main-sections`**: su media
query fuerza DOS columnas en el telefono, ilegible para dos reproductores. Las
paginas del Kit estan en `style.css?v=33` y las otras 60 en `v=32`, a
proposito: no usan la regla nueva.

**El paso semanal es un comando**, con el mismo texto del mailing (no es
trabajo nuevo):

```
cd C:\dev\herramientas-sebabru
node kit-paginas.js --borrador borradores/AAAA-MM-kit-NN.md --solo-mostrar
```

Lee el `.md` que la skill `kit-podcast` ya escribe cada semana, arma la pagina
(canonical, 6 OG, `Article` con `datePublished`, `BreadcrumbList`) y agrega la
fila al listado de la madre. `--solo-mostrar` imprime todo sin escribir. El
paso quedo documentado adentro de la skill `kit-podcast`.

**Lo unico que elige el script son el `<title>` y la `description`**, y las dos
salen de recortar las palabras de Seba: el `<title>` es el ultimo tramo del
titulo antes del `| Kit NN`, la `description` son las primeras oraciones hasta
~160 caracteres. Se pisan con `--titulo` y `--descripcion`. **No redactar nada
nuevo para estas paginas** ([[feedback_nunca_rellenar_texto]]).

Dos detalles que ya estan resueltos y conviene no volver a pensar: el **sitemap
se actualiza solo** (lo genera `generar-sitemap.mjs` recorriendo `public/`: paso
de 239 a 240 URLs), y el **menu y el pie** los copia de `public/kit/index.html`,
asi que cambiar el menu de la madre alcanza.

**La portada de `/kit/` es el episodio mas nuevo** (15/12/2026, pedido de
Seba: "que el 72 se vea primero"). Hasta esa fecha lo primero que se veia eran
los **reproductores genericos** --el show entero de Spotify y la playlist
entera de YouTube--, que no saben cual es el episodio de esta semana, y el mas
nuevo quedaba tres pantallas abajo, como un renglon de la grilla al lado del
Kit 19. El orden de ahora: portada del ultimo episodio, "Los episodios",
suscripcion y al final "Escucha todo el podcast" con los dos reproductores de
la serie, que es donde sirven.

- La escribe el mismo `kit-paginas.js`, entre `<!-- PORTADA-KIT:inicio -->` y
  `:fin`. **Se reemplaza entera, no se agrega**: la portada es una sola y es la
  del episodio mas nuevo, al reves del listado. Por eso `actualizarMadre` hace
  dos cosas distintas sobre la madre y **la portada se reescribe aunque la fila
  ya exista**: volver a correr el script para el mismo Kit tiene que dejar la
  madre identica, no a medias (comprobado por md5).
- Es el mismo facade y la misma `.kit-players` que la pagina del episodio, con
  el mismo `data-h="240"`: **no hizo falta CSS nuevo**, asi que no hubo que
  subir el `?v=` de `style.css` en las 61 paginas.
- **Sin la linea "Escuchalo en..." no hay ids y la portada no se toca**, con
  aviso. El script no inventa un enlace que Seba no escribio.
- El `og:image` de la madre sigue siendo `preview.webp`: la madre es la serie.
  La miniatura del episodio la pone `/kit/NN/`.
- **Ojo al regenerar un episodio ya publicado**: si salio con `--titulo` o
  `--fecha`, hay que volver a pasarlos o la pagina se regresa (paso con el 72:
  el `<title>` recortado y la fecha se perdieron en la primera corrida).

**Lo que espera a Seba:** aprobar el `<title>` y la `description` de `/kit/`
(son las dos unicas frases que no son suyas), y el texto del formulario de
`/kit/`, que todavia dice "el material de abajo lo podes usar igual" cuando las
12 casas se mudaron a `/kit/19/`.

**La senial a mirar el 16/12:** consultas tematicas de transitos **con clics**.
Las impresiones tematicas ya existen y dan cero clics, asi que mas impresiones
no seria la noticia ([[project_seo_linea_base]]).

Relacionado: [[feedback_kit_podcast]], [[reference_skills_seo_evaluadas]],
[[feedback_workflow_lunar]], [[feedback_deploy_requiere_commit]].
