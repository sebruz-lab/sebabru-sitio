---
name: project-avisos-i
description: "La estructura de avisos con el icono de i en circulo; en vivo desde el 04/12/2026 en el lector, y que falta la calculadora"
metadata:
  node_type: memory
  type: project
  originSessionId: 7a885481-d082-4e7f-8615-48bb47e50f76
  modified: 2026-12-04T14:35:11.634Z
---

Seba pidió (2026-12-04) "toda una estructura de avisos e indicaciones con la i
dentro de un círculo", adentro de la calculadora y fuera de ella, empezando por
el manual y el ebook.

**Primera tanda, en vivo desde el 04/12/2026**: el componente ⓘ del sitio
(`public/aviso.js` + `aviso.css`, el primer patrón de ayuda contextual que
tiene el sitio) y la explicación "Cómo se lee" del lector, con un diagrama SVG
animado, en `public/lector-ayuda.js`. El detalle técnico está en la sección
"Avisos e indicaciones" de `CLAUDE.md`; acá van solo las decisiones.

Decisiones de Seba de ese día, que no se deducen del código:

- **La ayuda NO se abre sola.** Solo con la ⓘ. Por eso la ⓘ está también en la
  página de entrada del manual y del ebook: ahí se encuentra antes de entrar al
  libro, que es lo que compensa no interrumpir.
- **El toque en el tercio central sigue abriendo el menú.** Se sumaron caminos
  (retención, deslizar hacia abajo, mover el mouse, la tecla ?), no se cambió
  lo que alguien ya podía haber aprendido.
- **El dibujo es un SVG animado en línea, no un GIF**, para que sirva en papel,
  en noche y en la paleta oscura del sitio sin tener tres archivos.

**Pendiente, segunda tanda**: los avisos adentro de la calculadora y en el
resto del sitio. La infraestructura está hecha de los dos lados —en tucarta ya
existía la tabla `INFOS`— así que lo que falta **no es código, es la lista de
dónde van**, y esa lista la decide Seba.

Ver [[project_tucarta]] y [[feedback_deploy_requiere_commit]].
