---
name: feedback_deploy_functions_timeout
description: "El deploy de functions falla con \"Timeout after 10000\" porque el proyecto está en Google Drive; se arregla con FUNCTIONS_DISCOVERY_TIMEOUT"
metadata:
  node_type: memory
  type: feedback
  originSessionId: 931bad6a-d25b-48d4-a5a2-c0ee444d404d
  modified: 2026-11-13T12:06:21.898Z
---

`firebase deploy --only functions` falla con `Error: User code failed to load. Cannot determine backend specification. Timeout after 10000.`

**Why:** no es un error del código. El proyecto vive en `g:\Mi unidad\` (Google Drive sincronizado) y cargar `functions/index.js` con todos sus `require` tarda ~6,5 segundos desde ese filesystem. El analizador del CLI, que corre local, tiene un límite de 10 s y se pasa. Verificado el 2026-11-13: `node -e "require('./index.js')"` cargaba bien en 6518 ms.

**How to apply:** deployar con el timeout subido:

```
FUNCTIONS_DISCOVERY_TIMEOUT=120 firebase deploy --only functions
```

No hace falta tocar el código ni mover el proyecto. Si alguna vez tarda todavía más (Drive sincronizando, antivirus), subir más el número.

Relacionado: [[project_deploy]], [[feedback_deploy_requiere_commit]]
