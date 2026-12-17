---
name: project_home_recorrido_live
description: "La home rediseñada (recorrido espacial en espiral, bloques con cámara) está LIVE en producción y commiteada en git; cómo se agregan bloques nuevos al recorrido"
metadata: 
  node_type: memory
  type: project
  originSessionId: 3a986d88-9313-4b73-a815-3f61ffd80ad5
  modified: 2026-11-03T10:14:28.948Z
---

La home con recorrido espacial (public/index.html, style.css, script.js) está en producción desde 2026-09-18. **Ya está commiteada en git** (confirmado 2026-11-02 con `git log`/`git status`: sin cambios pendientes) — la entrada anterior de esta memoria decía que seguía sin commitear, eso quedó desactualizado.

**Why:** cualquier cambio a la home pasa por el flujo normal del repo: commit + push, deploy lo hace `firebase-hosting-merge.yml`. Seguir usando bumps de `?v=N` en style.css/script.js cuando se toca ese CSS/JS (cache de 30 días).

**How to apply — agregar un bloque nuevo al recorrido:** pensar cada `.bloque` como una "estación" donde la cámara se detiene. Lo que importa para que no se superponga con sus vecinos es la **distancia euclídea** entre estaciones (`script.js` calcula `vis` por distancia al punto de cámara, radio pleno ~60px, se apaga del todo a ~530px de distancia), no el valor de `data-y` por sí solo — apuntar a ~700-1000 de distancia respecto a los vecinos inmediatos.

Regla de Seba para **posteos nuevos** (= bloques nuevos, 2026-11-03): van **al principio**, justo después de `bloque-intro`. Para hacerles lugar, **todas las estaciones existentes se corren con una traslación rígida** (mismo `+Δy` para todas, `data-x` igual) — así las distancias entre ellas quedan exactamente como estaban. Con 2 posteos nuevos: `Δy = +900`, y los nuevos toman las coordenadas que tenían las dos primeras estaciones originales (así su distancia al intro y entre sí ya está probada). Nunca meter bloques en huecos del medio (se superponía) ni reubicar estaciones existentes de otra forma. Hecho así por primera vez en commit f65f202 (curso "Tu identidad en el cielo" en (420,900) y "Calculá tu carta natal" en (-310,1350); el resto +900). La primera imagen del recorrido lleva `fetchpriority="high"`, las demás `loading="lazy"`.

Verificar con Puppeteer local (`file://.../index.html`): por cada índice de bloque, `scrollTo` a `escenaTrack.offsetTop + scrollable * (idx/(NB-1))`, esperar ~2.2-2.5s (la cámara tiene "resistencia"/lerp, no salta instantáneo) y confirmar que `getComputedStyle(blq).opacity` da 1 para ese bloque y <0.5 para todos los demás — recorrer los NB índices, no solo los bloques nuevos.

Lección aparte: `escuela.js` y `aula-abierta.js` se cachean 30 días (firebase.json); si se agrega un export nuevo, versionar la URL (`?v=N`) en todos los imports, o los navegadores con caché vieja dejan la página colgada en "Verificando". Ver [[project_deploy]].
