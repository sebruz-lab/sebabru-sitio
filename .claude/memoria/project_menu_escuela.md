---
name: project_menu_escuela
description: "El menu de las tres lineas de /escuela/ y de las aulas; que grupos tiene, de donde salen y donde se agrega un aula nueva"
metadata:
  node_type: memory
  type: project
  originSessionId: c9dba3a6-aafd-41da-92ad-09c7bd1281e2
  modified: 2026-11-17T18:39:46.160Z
---

Desde el 2026-11-16 `/escuela/` tiene un menu de **tres lineas** arriba a la derecha, y desde el 2026-11-17 **la misma barra esta dentro de cada aula**, asi se puede saltar de una a otra sin volver atras. Todo lo pinta `public/escuela/escuela.js`, que las aulas ya cargaban para verificar el acceso.

**Los enlaces del menu son absolutos a proposito.** El menu vive en dos lugares: uno relativo como `lunanegra/index.html` anda en la portada, pero desde un aula apunta a `/escuela/lunanegra/lunanegra/index.html`. Lo resuelve `rutaEscuela()`.

**Los grupos, en orden:**

1. **Mi cuenta** — solo con sesion. Mis datos (con un puntito de aviso cuando no sabemos el nombre), Mi calculadora, Mis diplomas, Cerrar sesion. Antes era un desplegable aparte; Seba lo pidio adentro del menu el 2026-11-17.
2. **Mis cursos** — solo con sesion, y abierto por defecto. Los cursos de esa persona y nada mas, sin importar el anio ni si son de la abierta. Salen de `usuarios/{mail}.cursos` cruzado con `CATALOGO_POR_SLUG`, que se arma de las dos listas de arriba del archivo. Van como enlaces directos, sin el candado: ya sabemos que tiene acceso.
3. **Escuela Abierta**, **2026** (y **2027** el dia que tenga cursos), **Egresadxs** — siempre, con o sin sesion, con todo el catalogo listado tenga acceso o no.

**Sin sesion** los dos primeros no estan y aparece el boton **Entrar** a la **izquierda** de las tres lineas. Con sesion ese boton se esconde.

**Para agregar un aula** alcanza con una entrada en `AULAS_POR_ANIO` (o `CURSOS_ABIERTA`) en `escuela.js`. Un anio con la lista vacia no se dibuja: por eso 2027 todavia no se ve. Ojo con los pares de nombre parecido (ver [[reference_slugs_aulas]]).

**En celular, dentro del aula**, las tres lineas se meten en la franja de arriba, a la izquierda del boton del temario; ese boton paso de hamburguesa a un **icono de lista**, porque dos hamburguesas juntas no se entienden.

Una sola lectura del documento del usuario sirve para las dos cosas: los cursos del menu y el aviso del nombre.

Relacionado: [[project_egresadxs]], [[project_titulos_egreso]], [[reference_slugs_aulas]], [[project_deploy]]
