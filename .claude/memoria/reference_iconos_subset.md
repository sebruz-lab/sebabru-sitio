---
name: reference_iconos_subset
description: "Los iconos del sitio salen de public/iconos.css, un subset propio: Font Awesome ya no se carga, y agregar un icono pide correr el generador"
metadata:
  node_type: memory
  type: reference
  originSessionId: 8c40496a-72a1-4a04-ac71-cbac6cac77b4
  modified: 2026-11-20T02:15:41.584Z
---

Desde el 19/11/2026 el sitio **no carga Font Awesome**. Los iconos salen de
`public/iconos.css`, un subset con los 83 que se usan de verdad, generado por
`C:\dev\herramientas-sebabru\iconos.js`.

**Los nombres de clase son los mismos de siempre**: `<i class="fa-solid
fa-chevron-down">` anda igual. Se pintan con `mask-image` y
`background-color: currentColor`, como el caret de `public/signos/signos.css`,
asi que heredan el color del texto.

**La trampa:** si alguien agrega al HTML un icono que no esta en el subset,
**sale vacio y no hay ningun error**. Hay que correr el generador y commitear
`public/iconos.css`:

```
node iconos.js              # seco, dice cuantos son
node iconos.js --confirmar  # escribe public/iconos.css
node iconos.js --prueba     # ademas deja una pagina con todos, para mirarla
```

Necesita Font Awesome instalado en `C:\dev\scratch\fa-subset` (la cabecera del
script tiene el comando). Un icono que se arma en JavaScript —`fa-${activo ?
'circle-check' : 'circle'}` en `/escuela/admin/`— el escaneo no lo ve: va en
`MANUALES`, dentro del script.

Tres reglas de `public/escuela/escuela.css` usaban la fuente por `content:
'\f078'`; ahora usan `mask-image` con el data URI inline. Si aparece otra,
mismo metodo.

Relacionado: [[project_deploy]] (versionar el `?v=` al tocar CSS compartido),
[[feedback_trabajo_pesado_c_dev]].

## Para disenar: los 82 en un SVG

`node iconos-exportar.js --confirmar` (misma carpeta) decodifica las data URI
de `iconos.css` y deja los 82 en una grilla, en un solo archivo, con el nombre
de clase como `id` de cada grupo (asi Illustrator los muestra por nombre en el
panel Capas). Escribe en `C:/dev/scratch/iconos-sitio.svg`; la copia para usar
esta en `g:\Mi unidad\Seba Bru\Identidad grafica\iconos del sitio.svg` (desde
el 24/11/2026).

**El dibujo de esos 82 es de Font Awesome, no propio.** Lo que se saco el
19/11/2026 fue la carga desde cdnjs, no la autoria: son los mismos trazados,
recortados y servidos desde el dominio. Licencia CC BY 4.0, que pide
atribucion. Los iconos realmente propios son los **glifos de los puntos**
(dibujos de Seba): `C:/dev/tucarta/ui/glyphs.js` y
`Identidad grafica/simbolos planetas.ai`.
