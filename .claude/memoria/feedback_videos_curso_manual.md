---
name: feedback_videos_curso_manual
description: Videos de clases (GUIDs) y textos de la calculadora en Firestore — desde 2026-11-01 Seba pidió que Claude los escriba con una llave de servicio dedicada (antes era manual)
metadata:
  node_type: memory
  type: feedback
  originSessionId: 3a986d88-9313-4b73-a815-3f61ffd80ad5
  modified: 2026-11-02T02:04:56.232Z
---

**Cambio de decisión (2026-11-01):** Seba pidió explícitamente que Claude suba directo a Firestore los textos de la calculadora (tucarta_textos/{punto-signo} { titulo, texto, publicado }) y que agregue los GUID de las clases nuevas a `cursos/{cursoId}.videos`, en vez de pegarlos él en el admin.

**Cómo (listo y probado leyendo, 2026-11-01):** llave de la cuenta de servicio `herramientas-claude` (rol Usuario de Cloud Datastore: solo Firestore) en `C:\dev\firebase-admin.json`, fuera de Drive y fuera del repo tucarta (está al lado). Herramientas en `C:\dev\herramientas-sebabru\` (firebase-admin, base `cursos`); sin `--confirmar` solo muestran:
- `node videos.js <curso>` lista; `node videos.js <curso> <GUID o link> --confirmar` agrega al final con arrayUnion (no duplica).
- `node textos.js` estado de los 36; `node textos.js archivo.json --confirmar` guarda { titulo, texto, publicado, actualizado } en tucarta_textos/{sol|luna|asc}-{signo}.
Antes de escribir, mostrar a Seba la vista previa. El clasificador bloquea explorar credenciales por cuenta propia (p. ej. el token del firebase CLI): usar solo esta llave. La cuenta firebase-adminsdk-fbsvc está INHABILITADA desde la auditoría de agosto (sus 10 claves no sirven; Seba puede borrarlas). Deploy de GitHub usa github-action-1345042476; la planilla usa formularios-de-inscripci-n (llave en functions/.env, ignorado por git).

**Por qué era manual antes:** la carpeta del sitio (`G:\Mi unidad\Seba Bru\SITIO`) está en Google Drive y la auditoría de agosto ([[project_security_audit_2026_08]]) encontró una clave de Firebase Admin expuesta ahí. Por eso la llave nueva NUNCA va en Drive ni en el repo.

**Si la llave fallara:** volver al flujo manual: avisar en el mismo mensaje qué curso y qué GUID exacto pegar en `/escuela/admin` → "Videos de curso" → "Agregar clase" (arrayUnion, al final; el orden sigue el DOM, incluidos los "Encuentro práctico" desplegables, que consumen posición).

**Error recurrente a vigilar:** al agregar una clase nueva a mano en el HTML de un aula (`<article class="clase-item">`), el `<iframe>` tiene que quedar SIN `data-src` (vacío) para que `poblarVideosClases()` (`escuela.js`) lo llene después de verificar el acceso. Si se pega la URL de Bunny/YouTube en `data-src`, el video queda público. Pasó al menos 4 veces (2026-09-22). Chequearlo siempre. Ver también [[reference_bunny_upload_tools]].
