---
name: project_proteccion_textos
description: "Lo que se hizo y lo que se decidio el 22/11/2026 para cuidar los textos propios: robots de IA, atribucion al copiar, y que textos no se ceden nunca"
metadata:
  type: project
---

El **22/11/2026**, a partir de una propuesta de un tercero para publicar textos
de Seba en su sitio, se armo la defensa del propio. Tres cosas en vivo y una
decision.

## En vivo

- **`public/robots.txt`**: bloquea 19 rastreadores de **entrenamiento** de IA y
  **deja pasar los de busqueda con IA** (`OAI-SearchBot`, `Claude-SearchBot`,
  `PerplexityBot` y los que dispara una persona). Esos citan y enlazan: son la
  unica forma de aparecer en la respuesta de un asistente, y bloquearlos seria
  un autogol. **A los permitidos no hay que darles grupo propio**: en
  `robots.txt` gana el grupo mas especifico y gana entero, asi que un grupo los
  sacaria del `Disallow: /textos/` y los 236 JSON crudos quedarian rastreables.
  El razonamiento completo esta en comentarios dentro del archivo.
- **`public/origen.js`**: atribucion al copiar. Mas de 200 caracteres copiados
  se llevan la firma y la URL de la pagina, en `text/plain` y `text/html`. Va
  ahi porque es el **unico JS que cargan las 264 paginas**, incluidas las 196
  generadas: no hubo que tocar ningun HTML y el regenerado no lo pisa. Se
  descarto a proposito el texto oculto (`font-size: 0`): esta nombrado en las
  politicas de spam de Google y un lector de pantalla lo lee igual.
- La routine mensual de vigilancia, en [[project_routines_agendadas]].

## La decision, que es lo que mas importa

**No hay forma de impedir que copien un texto publico.** Entonces la pregunta
no es como protegerlo sino **que textos valen el riesgo**:

- **No se ceden** los que ya trabajan para el SEO o las ventas: los 196 de
  `/carta-natal/`, los 36 de la calculadora, los 200 de `/signos/`, el ebook.
- Lo que se cede son textos de segunda linea o escritos para ese contexto,
  donde el valor es la mencion y no el ranking.
- **Lo que de verdad no tiene que circular va detras del login de la escuela**,
  como el Manual de Primer Anio. Una licencia protege de alguien de buena fe que
  se descuida; el login protege de todo lo demas.

Y una distincion para no confundirse: una copia **con credito y enlace suma**.
La que hace dano es el scrapeo sin atribucion y el refrito por IA.

## Como se evalua si un sitio ajeno aporta autoridad

Lo barato y suficiente, en ese orden: `site:dominio.com`; el nombre de marca
entre comillas (si no rankea por su propio nombre, no hay nada); y
`"dominio.com" -site:dominio.com`, **que es el que importa**, porque sin
menciones de terceros no hay autoridad. Despues el DR de Ahrefs. Lo que no se
ve desde afuera (clics e impresiones de Search Console) se pide: si no lo
muestran, eso tambien es informacion.

Caso concreto de ese dia: `astromicelio.devenirmovimiento.es` daba **cero
menciones en toda la web**, era un **subdominio del portfolio del
desarrollador** (no un dominio propio), sin blog, con ~230 fichas
autogeneradas, y con un servidor MCP para que una IA consuma su contenido.
Seba decidio no ofrecerle nada.

Relacionado: [[project_seo_linea_base]], [[project_paginas_textos]],
[[project_ebook_identidad]], [[reference_github_repo]]
