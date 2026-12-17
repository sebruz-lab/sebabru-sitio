---
name: feedback_deploy_requiere_commit
description: Un firebase deploy manual sin commit se revierte en el proximo push; hay que commitear y pushear siempre
metadata:
  node_type: memory
  type: feedback
  originSessionId: 3f5f9034-9248-47b2-b105-18f4b2ba5737
  modified: 2026-11-02T03:07:02.463Z
---

En este repo hay dos caminos de publicacion que compiten: `firebase deploy` desde la maquina (sube lo que hay en disco) y el workflow `firebase-hosting-merge.yml`, que deploya en **cada push** y sube **solo lo commiteado**. El segundo siempre gana. Un deploy manual sin commit dura hasta el proximo push de cualquier cosa, aunque sea de otro archivo.

**Why:** ya paso dos veces. Una clase nueva (Jupiter en planetas) se deployo a mano y desaparecio del sitio ~1h despues, cuando un commit no relacionado disparo el workflow; de paso se llevo puesto trabajo sin commitear de /signos/libra. El usuario lo reporto como "se borro la clase". No fue cache ni Firestore: el HTML servido no tenia el articulo.

**How to apply:** despues de editar el HTML de un aula, commitear y pushear, y dejar que el workflow deploye; esperar y verificar contra `sebabru.com` con curl, no contra el disco. Si algo "no aparece" y el archivo local si lo tiene, mirar `git status` primero. Cuando queden cambios ajenos sin commitear en el working tree, avisarlo antes de pushear: no se pierden del disco, pero siguen sin publicarse.

Aplica tambien a Cloud Functions, no solo a hosting: el orden correcto es **commit + push primero, deploy manual despues** (no al reves). Si se deploya `functions:algo` a mano y recien despues se commitea, hay una ventana donde lo que corre en produccion no esta documentado en git -- y si algo interrumpe la sesion antes del commit, queda indetectable. (2026-11-02: lo marco otra sesion de Claude en este mismo proyecto, trabajando en tucarta -- confirma que el orden importa en los dos repos.) Para deploy de funciones, ademas correr siempre `set FUNCTIONS_DISCOVERY_TIMEOUT=120` antes (evita el timeout de carga por estar en Drive), ver [[project-tucarta]].
