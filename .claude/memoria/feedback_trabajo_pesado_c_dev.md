---
name: feedback_trabajo_pesado_c_dev
description: "Los npm install y los archivos temporales grandes van en C:/dev/scratch, nunca adentro del proyecto, porque Google Drive corrompe las escrituras"
metadata:
  node_type: memory
  type: feedback
  originSessionId: aaf9d201-672d-4cbd-9e4a-bfd5f2119a45
  modified: 2026-11-14T23:22:39.566Z
---

El trabajo pesado (instalar dependencias, archivos temporales grandes) va en `C:\dev\scratch`, nunca adentro de `g:\Mi unidad\Seba Bru\SITIO`. Pedido de Seba el 2026-11-14, después de que pasara el problema.

**Por qué:** el proyecto vive en Google Drive, y Drive corta las escrituras mientras sincroniza. Un `npm install` dentro de `functions/` dejó **4152 archivos en cero**, incluidos los `package.json` de `puppeteer-core` y `mercadopago` — o sea, el deploy habría fallado en el discovery. No avisa de nada: la única señal fue un `TAR_ENTRY_ERROR UNKNOWN: unknown error, write` perdido entre los warnings, y `npm` terminó con código 0.

**Cómo aplicarlo:** copiar el `package.json` a `C:\dev\scratch\<algo>`, correr ahí el `npm install`, verificar que los módulos carguen (`node -e "require('x')"` de los importantes) y recién entonces traer el resultado con `robocopy <origen> <destino> /MIR /R:4 /W:1 /MT:8`. Robocopy reintenta, que es lo que hace falta sobre Drive. Un código de salida menor a 8 es éxito: 3 significa que copió y borró sobrantes.

Seba descartó a propósito sacar `node_modules` de Drive con un junction: no está claro si Drive respeta ese tipo de acceso directo o sincroniza igual el destino, y el problema solo aparece al instalar.

Relacionado: [[project_titulos_egreso]], [[feedback_deploy_functions_timeout]], [[project_deploy]]
