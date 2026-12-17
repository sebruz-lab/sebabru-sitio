---
name: feedback_centrar_texto
description: "Las dos razones por las que algo no se centra en sebabru.com: text-align-last (ya resuelta) y un elemento que ocupa todo el ancho"
metadata:
  type: feedback
---

Cuando un texto **no se centra** en sebabru.com aunque el CSS diga
`text-align: center`, la causa es casi siempre la misma, y Seba la noto el
2026-11-19 ("pasa muchisimas veces esto de que no se centren los contenidos").

`public/style.css` declara `p { text-align: left; text-align-last: left; }`,
mas `text-align: left` en `h2` y en `h3..h6`.

**Why:** en un parrafo de **una sola linea**, esa linea es tambien la ultima,
asi que la propiedad que manda es `text-align-last`, no `text-align`. El
`text-align: center` queda escrito, se lee bien, y no hace nada. Por eso el bug
es tan dificil de ver: el codigo parece correcto.

**How to apply:** para centrar un parrafo hay que escribir las dos
declaraciones, siempre:

```css
.loquesea { text-align: center; text-align-last: center; }
```

Y para centrar desde el contenedor hay que acordarse de que `p`, `h2` y
`h3..h6` traen su propio `text-align: left`: heredar no alcanza, va en el
elemento.

Ya habia mordido antes sin que se detectara la causa comun: `/links/`,
`/consultas/formulario.html` (tres veces) y `404.html` tienen cada uno su
`text-align-last: center` puesto a mano.

**Resuelto el 2026-11-19:** se saco esa declaracion de `public/style.css` y de
las dos copias inline del CSS critico (la home y `/formaciones/`), y las 61
paginas pasaron a `style.css?v=32`. Hoy alcanza con `text-align: center`.
Donde si corresponde, y **no se toca**, es en `public/libros/style.css`, que
justifica el texto: ahi evita que la ultima linea se estire.

## La segunda trampa, que da el mismo sintoma

Centrar el texto de un contenedor **no mueve a un hijo que ya ocupa todo el
ancho**. El caso que lo revelo: `.btn-sutil` esta declarado **dos veces** en
`public/style.css`, y la segunda lo pone en `display: flex`; un flex de nivel
bloque ocupa todo el ancho, asi que no hay nada que centrar y el contenido se
alinea al principio. Es lo que pasaba con el "Volver al inicio" de la 404.

Se arregla con `display: inline-flex` (vuelve al flujo del texto) o, si tiene
que seguir siendo de bloque, con `width: fit-content; margin: 0 auto`.

**Como distinguirlas:** si el texto esta a la izquierda dentro de una caja que
ocupa todo el ancho, es esta segunda. Si la caja se ajusta al texto y aun asi
no se centra, era la del `text-align-last`.

Quedo escrito tambien en el `CLAUDE.md` del repo.

Relacionado: [[feedback_curly_quotes]], [[project_deploy]]
