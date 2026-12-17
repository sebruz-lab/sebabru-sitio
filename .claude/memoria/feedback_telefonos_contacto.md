---
name: feedback-telefonos-contacto
description: Que telefono y que mail van en cada lugar del sitio; el de Seba solo para lo critico y lo tecnico
metadata:
  node_type: memory
  type: feedback
  originSessionId: e518d39d-9152-4115-b878-a6b41ff728a5
  modified: 2026-11-25T18:22:45.547Z
---

El telefono publico del sitio es **el de Clari, +5493544559877**, y el mail
publico es **info@sebabru.com**. El celular de Seba, **+5493544584122**, va
**solo en lo critico y lo que requiere correccion tecnica**: el soporte de las
aulas virtuales, los avisos de "no se pudo iniciar el pago" y la pagina de
gracias cuando un pago no se verifica. Cursos, comprobantes, ventas y consultas
van siempre a Clari.

**Why:** criterio fijo de Seba (25/11/2026). Su celular no es una linea de
atencion: si aparece en un boton de venta o en un comprobante, le llega a el
todo lo que Clari tiene que resolver. Al reves, un problema tecnico que Clari no
puede arreglar no sirve de nada en su chat.

**How to apply:** en `functions/index.js` el numero de Clari es
`AGENDA_WHATSAPP_CLARI` (el nombre dice AGENDA pero lo usan tambien los mails de
inscripcion) y el de Seba es `AGENDA_WHATSAPP_SEBA`, que es la videollamada de
la consulta y no un contacto. Dos trampas comprobadas el 25/11/2026, cuando se
arreglaron diez lugares con el numero cruzado:

1. **El saludo del mensaje prellenado.** Los enlaces de comprobante llevan
   `?text=Hola%20Clari...`. Decian "Hola Seba" incluso donde el numero ya era el
   de ella: a quien lo recibe le llega un chat encabezado con otro nombre y
   piensa que se equivoco de conversacion.
2. **El chequeo de CI tiene su propia copia.**
   `.github/chequeo/chequeo.mjs` (`WHATSAPP_COMPROBANTES`) valida el enlace del
   comprobante de `/lilith/`. Si se cambia la pagina y no el chequeo, el deploy
   se frena.

El bloque del comprobante esta **dos veces**: inline en
`public/escuela/abierta/index.html` y en `public/escuela/aula-abierta.js`. Los
dos se tocan juntos, y `aula-abierta.js` necesita bump de `?v=` en las 8 aulas.

Relacionado: [[project_consultas_form]], [[feedback_mails_estilo]],
[[feedback_deploy_requiere_commit]].
