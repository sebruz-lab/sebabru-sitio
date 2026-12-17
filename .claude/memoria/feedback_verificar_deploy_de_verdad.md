---
name: verificar-deploy-de-verdad
description: Un 200 en sebabru.com no prueba que el deploy entró; hay que buscar contenido nuevo. Y nada de comillas en los hooks predeploy de firebase.json.
metadata:
  node_type: memory
  type: feedback
  originSessionId: 61615a21-d1b1-4b73-8768-b63f9485cd36
  modified: 2026-11-08T23:56:00.554Z
---

Para dar un deploy por bueno hay que **buscar en la página algo que sólo exista en la versión nueva** (una clase, un id, un texto), con `Cache-Control: no-cache` y un `?cb=` al azar. Un `200` lo devuelve igual el sitio viejo: si el deploy falla, Firebase sigue sirviendo la versión anterior y no se nota.

**Por qué:** el 2026-11-08 un `predeploy` roto en `firebase.json` abortó todos los deploys desde el 2026-11-06. Durante dos días se verificó con `curl -o /dev/null -w %{http_code}` sobre `/cartas/`, que daba 200 todo el tiempo, así que el problema pasó inadvertido y la v1.17.0 nunca llegó a producción.

**El hook en sí:** `firebase deploy` corre los `predeploy` a través de un shell que **se come las comillas simples** — `node -e "...require('fs')..."` llega como `require(fs)` y falla siempre, aunque la condición no se cumpla. Probarlo con `sh -c` en Windows **no** reproduce el problema. Si hace falta un hook, que llame a un archivo (`node tools/algo.mjs`), sin comillas en la línea. Hoy no hay ninguno: la protección la da el workflow, que hace `test -f public/cartas/index.html` después de bajar la release.

Ver [[feedback_deploy_manual_borra_cartas]] y [[feedback_deploy_requiere_commit]].
