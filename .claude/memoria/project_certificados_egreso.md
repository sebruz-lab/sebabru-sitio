---
name: project_certificados_egreso
description: Los certificados de egreso llevan DNI; desde 2026-11-13 no se publican y salen por una function con sesión
metadata:
  node_type: memory
  type: project
  originSessionId: 931bad6a-d25b-48d4-a5a2-c0ee444d404d
  modified: 2026-11-13T12:06:35.595Z
---

Los certificados de egreso **llevan el DNI de cada persona impreso en el PDF**. Hasta el 2026-11-13 estaban en `public/escuela/certificados/pdfs/` y se bajaban sin sesión desde una URL adivinable (el archivo se llama como la persona), y la página listaba los 4 nombres completos en texto plano en el JS.

Cómo quedó:
- Los PDF viven en `functions/certificados/`, que no se publica.
- Los entrega `exports.descargarCertificado` (`functions/index.js`): exige Bearer ID token, 20 pedidos por 10 min por IP, valida el nombre de archivo contra `/^[a-zA-Z0-9._-]+\.pdf$/` y responde con `Cache-Control: private, no-store`.
- Quién puede bajar qué está en la colección `certificados` de Firestore, un doc por persona con el mail como id: `{ archivo, nombre, curso }`. Cerrada a los clientes en `firestore.rules` (`read, write: if false`): la escribe solo el Admin SDK.
- La página `/escuela/certificados/` ahora es `noindex`, pide sesión y entrega solo el propio, bajando el PDF como blob (no hay URL pública).
- Se carga con `node certificados.js <mail> <archivo.pdf> --confirmar` en `C:\dev\herramientas-sebabru`. `--listar` muestra el padrón y busca cuentas parecidas por nombre, pero **sugiere, no asigna**: emparejar mal es mandarle el DNI de alguien a un tercero.

**El padrón está vacío a propósito** (decisión de Seba, 2026-11-13): cuando se generen los PDF nuevos, las inscripciones van a venir ya asociadas a un mail, y ahí se carga cada uno. Mientras esté vacío, nadie puede bajar nada, que es el estado correcto.

Pendiente: el DNI quedó en el historial de git. El repo es privado, así que no es urgente, pero si alguna vez se hace público hay que reescribir historia antes.

Relacionado: [[project_security_audit_2026_11]], [[reference_github_repo]]
