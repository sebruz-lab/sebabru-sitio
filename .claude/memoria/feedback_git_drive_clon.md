---
name: feedback-git-drive-clon
description: Un merge o rebase sobre el arbol en Drive puede fallar a mitad; y ojo, `git status` ahi marca cientos de archivos modificados que no lo estan
metadata:
  node_type: memory
  type: feedback
  originSessionId: c05501e0-fa62-4fd8-88e7-309abed920a5
  modified: 2026-12-11T13:00:00.000Z
---

Despues de tocar muchos archivos del sitio, **no hacer `git pull`, `rebase` ni
`merge` sobre el arbol de `G:\Mi unidad\...\SITIO`**: integrar y pushear desde
un clon en `C:\dev\scratch`. Para llevar los commits locales alla, pushearlos a
una rama temporal (`git push origin HEAD:refs/heads/<rama>`), que solo manda
objetos y no toca el arbol; despues mergear en el clon, pushear `main` y borrar
la rama.

**Por que:** Google Drive retiene archivos mientras sincroniza, y git necesita
reescribir el arbol entero cuando el indice quedo con los `stat` sucios. El
10/12/2026, tras cambiar 282 HTML, un `git pull --rebase` fallo con
`unable to create file ... File exists` **a mitad del checkout**: aborto con
"could not detach HEAD" pero ya habia reescrito parte del arbol, que quedo
desviado hacia el remoto. Seis archivos de `/carta-natal/` quedaron en un
estado donde existen y se listan, pero no se dejan abrir ni consultar su ACL
("Acceso denegado", tambien para `Get-Acl`).

**Como aplicarlo:**

- **`git status` MIENTE en ese arbol, y hay que medirlo antes de decidir nada.**
  Medido el 10/12/2026: 270 archivos listados como ` M` y **0 con diff real**
  (`git diff --numstat` vacio). La prueba decisiva es el hash: para
  `public/lunanueva/sagitario26/index.html` el blob del indice y el del arbol
  son el mismo, y solo difiere el de `git hash-object --no-filters`. Es
  `core.autocrlf=true` mas Drive reescribiendo los archivos con CRLF: git ve
  el `stat` cambiado, normaliza al comparar y no encuentra diferencia.
  `git update-index --refresh` no lo limpia; `git checkout -- .` si, y es
  seguro cuando el diff real es cero (ver el punto del merge).
- **Consecuencia practica: no dar por sucio lo que dice `git status`.** Ese
  mismo dia costo un clon entero: con 270 archivos "modificados" se dio por
  hecho que un `merge` se iba a plantar, y no habia nada que pisar. Dos
  comandos lo resuelven: `git diff --numstat | wc -l` y, si hay dudas sobre un
  archivo, comparar `git ls-files -s` con `git hash-object`.
- **El `merge --ff-only` igual se niega, y se destraba con un `checkout`.**
  Medido el 11/12/2026: con el diff real en cero, `git merge --ff-only` corto
  con "Your local changes to the following files would be overwritten by merge"
  nombrando cuatro de los 270. El contenido coincidia (el blob filtrado, el del
  indice y el de HEAD eran el mismo `d09f33e0`); lo que no coincide es el
  **tamanio en disco**, porque los bytes son CRLF, y la verificacion del merge
  se guia por ahi. **El arreglo es `git checkout -- .`** antes de mergear:
  reescribe los 270 con LF, no pierde nada porque el contenido es identico, y
  deja `git status` en cero de verdad. Comprobar primero las tres cosas, que es
  lo que lo hace seguro: `git diff --numstat` vacio, `git diff --cached
  --numstat` vacio y nada sin seguimiento que el merge vaya a traer.
- **Un archivo sin seguimiento que el merge trae tambien lo traba.** Paso con
  `public/collab/index.html`, escrito en el arbol de Drive por otra sesion y ya
  commiteado desde el clon. Se compara el blob (`git hash-object` contra
  `git rev-parse origin/main:<ruta>`) y, si es el mismo, se borra la copia
  local; si difiere, **parar** y mostrar el diff.
- **El clon es UNO y permanente: `C:/dev/scratch/sitio-push-v1260`.** No
  estrenar uno por publicacion; alcanza con `git pull` ahi. Tiene dos remotos a
  proposito: `origin` apunta al arbol de Drive y `gh` a GitHub. El 11/12/2026
  se borraron dos clones viejos (`sitio-merge`, `push-egresados`, 117 MB) que
  habian quedado de publicaciones ya hechas.
- El reflejo de arreglarlo con `git reset --hard` es el peligroso: en ese arbol
  puede haber trabajo sin commitear de Seba, que trabaja en paralelo en otra
  sesion. Antes de cualquier comando que descarte, medir como dice el punto de
  arriba.
- Los commits nunca se pierden en estos fallos: lo que se desordena es el
  arbol. Primero poner los commits a salvo en GitHub, despues pensar.
- Es la misma causa que [[feedback-trabajo-pesado-c-dev]], en otra forma: el
  trabajo pesado sobre archivos no va adentro de Drive.
