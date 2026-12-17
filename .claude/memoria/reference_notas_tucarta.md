---
name: reference-notas-tucarta
description: "Las notas de trabajo de la calculadora viven en C:/dev/tucarta-notas, fuera del repo, porque tucarta es publico"
metadata:
  node_type: memory
  type: reference
  originSessionId: 4f8f8976-30d8-4067-a92b-c60eb7d23039
  modified: 2026-12-10T21:07:52.529Z
---

**Las notas de trabajo de la calculadora viven en `C:/dev/tucarta-notas`**, no
adentro de `C:/dev/tucarta`. Se mudaron el 10/12/2026 por decision de Seba: ese
repo es **publico** y las notas guardan correspondencia en curso y nombres de
terceros, que no necesitan publicarse. Lo que si hace falta es que esten a mano
de cualquier ventana que trabaje el tema.

Hay que leerlas **antes de tocar los husos de Argentina**. El puntero tambien
quedo escrito en la seccion "Notas de trabajo" de `C:/dev/tucarta/CLAUDE.md`, y
`.gitignore` ignora `notas/` entera para que recrear la carpeta ahi no publique
nada por descuido.

Que hay:
- `husos-fuentes-primarias.md`: el relevamiento de decretos nacionales y leyes
  provinciales de 1988-1993 con el articulado transcripto. Es la fuente de por
  que la calculadora corrige lo que corrige. La **seccion 10** tiene el camino
  pendiente: partir Chubut a `America/Argentina/ComodRivadavia`, que ya existe
  como `Link` a Catamarca.
- `pendientes.md`: lo pedido y no hecho, y lo que salio en cada version.
- `mail-*.txt`: el intercambio con `tz@iana.org` y con Astrodienst. Cada uno
  arranca con la regla de composicion de [[feedback-lista-publica-mail-nuevo]].

**Las versiones viejas de estas notas siguen en la historia publica del repo**
(commits `16cbc41` y `93d1ddd`, de noviembre y diciembre de 2026). No se
reescribio la historia: no hay direcciones de correo en ninguna de ellas, y los
nombres que aparecen ya son publicos. Si alguna vez hace falta borrarlas de
verdad, es un force-push y lo decide Seba.

Ver [[project-tucarta]] y [[project-husos-argentina]].
