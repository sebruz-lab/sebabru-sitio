---
name: project-buscador-lugares
description: Por qué el índice de lugares no se agranda y cuál es el plan cuando falta un lugar de nacimiento
metadata:
  node_type: memory
  type: project
  originSessionId: 6888d124-24e8-4b68-94bc-9df062ec3099
  modified: 2026-12-10T22:30:00.000Z
---

El buscador de lugares (repo `C:\dev\tucarta`, `places/`) arma un índice
estático desde GeoNames: **Argentina, Uruguay y España completos**
(`COMPLETOS` en `places/build/lugares.mjs`) y el resto del mundo solo con
localidades de más de 1000 habitantes (`cities1000`). Son 209.353 lugares en
**6.751 archivos**, que resultan ser el **97% de todo lo que se sube en cada
deploy** (el sitio propio tiene 211 archivos).

Por eso, cuando falta un lugar, **no se agranda el índice**: desde el
2026-11-05 hay un respaldo en línea. La Cloud Function **`buscarLugar`**
consulta GeoNames con la cuenta **`sebabru`** (`GEONAMES_USER` en
`functions/.env`, gratis: 10.000 créditos/día y 1.000 por hora) y devuelve el
mismo formato de 7 campos que el índice local. En el front, `conectarBuscador`
acepta una opción `respaldo`. Lo usaban **solo los formularios del sitio**;
desde el **10/12/2026, por decisión de Seba, lo usa también la calculadora**
(`/cartas/`): las cinco llamadas pasan `respaldo`, con espera de 350 ms y caché
en memoria. **Lo único que sale de ahí es el texto del campo de lugar**, y solo
cuando el índice local no encontró nada.

**Al probarlo: el CORS de `buscarLugar` solo acepta `sebabru.com` y los dos
dominios de Firebase**, así que en `npm run dev` y en `npm run preview` el
respaldo no contesta y el buscador se queda con el índice. Se ve recien en
producción.

Dos cosas que conviene no perder:
- `style=FULL` **sí trae el huso IANA** en la misma respuesta (la documentación
  no lo dice), así que alcanza una sola llamada por búsqueda.
- Para Argentina la zona se resuelve con la **misma tabla por provincia** que
  usa el build del índice, no con la que da GeoNames por polígono. Si se
  tocara una sin la otra, la misma persona tendría dos cartas distintas según
  por qué camino encontró su lugar.

Dos cosas medidas que conviene recordar antes de tocar el índice:
- Los parajes argentinos (`L.LCTY`, 2.771) quedan afuera por el filtro de
  clase P en `lugares.mjs:63`. Sumarlos es barato.
- Subir `MAX_BYTES` (hoy 60 KB) desacopla la cantidad de archivos del volumen
  de datos: a 150 KB se pueden triplicar los datos con menos archivos que hoy.

Ver [[project_consultas_form]] y [[project_tucarta]].
