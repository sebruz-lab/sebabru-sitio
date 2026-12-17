---
name: project_egresadxs
description: /escuela/egresadxs/ lista a quienes tienen el título de la formación completa; los perfiles se cargan a mano en perfiles.js
metadata:
  node_type: memory
  type: project
  originSessionId: aaf9d201-672d-4cbd-9e4a-bfd5f2119a45
  modified: 2026-11-17T18:00:00.000Z
---

Desde el 2026-11-16 está en vivo `/escuela/egresadxs/`: la lista pública de quienes tienen el título de la **formación completa**, sin separar por año. Cada nombre es un acordeón que abre su perfil (foto, dónde trabaja, bio corta, WhatsApp, mail, Instagram, sitio) para que la gente pueda tomar sesiones con ellxs. Arrancó con los 8 títulos emitidos (ver [[project_titulos_egreso]]).

**Desde el 2026-11-17 es una grilla de botones chicos y el perfil sale en un emergente** (lo pidio Seba): tres por fila en compu, una sola en celular. El acordeon no servia dentro de una grilla, porque abrir uno empuja toda la fila de al lado. El enlace compartido sigue funcionando igual: la direccion `#nombre-apellido` abre el emergente al cargar la pagina. El slug va sin acentos porque el enlace se pega en WhatsApp.

**El orden es al azar en cada carga** (Fisher-Yates), no alfabetico: la formacion es una sola y no hay razon para que alguien quede siempre primero. Lo eligio Seba entre las dos opciones.

Quien no tiene perfil no abre nada, ni siquiera por el enlace `#nombre`: un emergente con el nombre solo parece un error.

**Los perfiles están en `public/escuela/egresadxs/perfiles.js`**, un array que es lo único que hay que tocar para agregar a alguien; el orden lo pone la página. La página **no lee Firestore**: `titulos` está cerrada a los clientes y lleva el DNI, así que no puede ser la fuente de una lista pública.

**Los datos de contacto van solo cuando la persona los manda.** Los mails están en `titulos` pero no se copiaron ahí: publicar el mail o el teléfono de alguien sin que lo pida es otra cosa que listar su nombre. Quien no tenga perfil aparece igual, con el nombre solo y sin acordeón. Al 2026-11-17 están los 11 nombres y ningún perfil: faltan los datos.

Las fotos van en `public/escuela/egresadxs/img/` (cuadradas, 400x400, .webp). La carpeta todavía no existe.

**Lo que sigue:** cuando haya certificados de los cursos sueltos, cada uno lleva su propia pagina colgando de ahi (`/escuela/egresadxs/<curso>/`). Desde el menu de `/escuela/` se llega por el grupo Egresadxs (ver [[project_menu_escuela]]).

Relacionado: [[project_menu_escuela]], [[project_titulos_egreso]], [[feedback_deploy_requiere_commit]], [[feedback_og_tags]]
