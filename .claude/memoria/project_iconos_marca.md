---
name: project-iconos-marca
description: Los iconos de pantalla de inicio del sitio y de la calculadora salen de iconos-marca.py; en vivo desde el 10/12/2026
metadata:
  node_type: memory
  type: project
  originSessionId: c05501e0-fa62-4fd8-88e7-309abed920a5
  modified: 2026-12-10T13:42:10.380Z
---

Las dos marcas de iconos las genera `C:\dev\herramientas-sebabru\iconos-marca.py`
(Pillow, supermuestreo K=6). `python iconos-marca.py --instalar` rehace todo y
lo copia a `public/` y a `C:\dev\tucarta\ui\public\`. Es determinista: no hay
nada hecho a mano. En vivo desde el 10/12/2026.

- **Marca A, el sitio**: una orbita sobre el recorte izquierdo de
  `G:\Mi unidad\Seba Bru\Identidad grafica\557223a2a617bd24727ab66e5a5488a8.jpg`.
- **Marca B, la calculadora**: la rueda natal de trazo fino sobre blanco.
- Son **distintas a proposito**: quien instale las dos tiene que poder
  diferenciarlas en la pantalla de inicio.

Lo que conviene no volver a discutir:

- **El sitio va en `display: browser`, no `standalone`.** Salta a Mercado Pago,
  PayPal, YouTube y Spotify: en una ventana sin barra del navegador eso es un
  callejon sin salida. Lo que se queria era el icono, no una app.
- **iOS ignora el manifest para el icono.** Sin `<link rel="apple-touch-icon">`
  en el HTML, el iPhone guarda una captura de la pagina. Y sin
  `apple-mobile-web-app-title` el icono queda rotulado con el `<title>` entero.
- **El bloque del `<head>` esta en 282 paginas y tambien en los dos
  generadores**, `paginas-textos.js` y `kit-paginas.js`: sin eso la proxima
  regeneracion lo pisa en las ~200 que arman. Mismo olvido que el `og:image`
  (ver [[feedback-og-tags]]).
- Quedan afuera `public/Mey/index.html` (pagina ajena) y el `contenido.html`
  del ebook (fragmento sin `<head>`). Las dos de `misterios/estrella/` van sin
  `theme-color`, porque traen el suyo.
- El favicon viejo con la cara de Seba esta en `public/img/seba-redondo.ico`.

Ver [[project-tucarta]] para como se publica la calculadora (tag, y despues
subir `tucarta.version` en el sitio).
