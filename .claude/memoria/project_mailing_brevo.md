---
name: project_mailing_brevo
description: "Mailing con Brevo, en vivo desde 2026-11-12: listas, ids, trampas conocidas y el estado de la campaña de invitación"
metadata:
  node_type: memory
  type: project
  originSessionId: 0c9bd77c-dce7-4a89-b28a-4708b0fe773d
  modified: 2026-11-12T20:54:17.563Z
---

El mailing con Brevo quedó **funcionando el 2026-11-12**. Dominio autenticado, 379 contactos, formulario publicado en el sitio. El detalle técnico está en `CLAUDE.md` del repo y el manual de las herramientas en `C:\dev\herramientas-sebabru\BREVO.md`.

**Ids de las listas** (en `functions/.env` y en `C:\dev\brevo.json`): suscriptores 4, alumnos 5, interesados 6, consultas 7, libro 8. Hay una lista "Su primera lista" (id 2) que crea Brevo sola y no se usa. La suscripción es de un solo paso desde el 2026-11-12: la plantilla de doble opt-in (id 1) quedó sin uso pero `pedirDobleOptin()` sigue en `brevo.js` por si se vuelve atrás.

**Tres trampas que ya costaron tiempo:**
- Al contar contactos de una lista, el campo es `uniqueSubscribers`. `totalSubscribers` existe y casi siempre da 0.
- El importador de archivos de zona DNS de Hostinger **corta los valores en el primer punto y coma** (no respeta las comillas), así que rompe cualquier DKIM o DMARC. Esos se cargan a mano por el formulario. Y agregar un TXT en la raíz desde el formulario **reemplazó todos los demás TXT** una vez: conviene exportar la zona antes y después de tocar algo.
- `dominioRecibeCorreo()` no salva de los typos: `gmial.com` tiene registro A aunque no tenga MX, así que pasa la verificación. Lo único que lo agarra es la lista explícita `DOMINIOS_MAL` en `brevo-comun.js`.

**Plantillas de Brevo:** 1 doble opt-in (sin uso), 2 bienvenida, 4 ebook. El alta con `origen: "ebook"` (la pagina `/ebook/`) recibe la 4 en lugar de la 2, via `plantillaDeAlta()` en `functions/index.js`. El enlace al libro esta **solo** en esa plantilla, no en la pagina.

**Campaña "sumate" (invitación a alumnos y consultantes), preparada el 2026-11-12:** 369 personas repartidas en 5 listas `Sumate tanda N` (ids 9 a 13): 50 / 56 / 66 / 115 / 82, la primera de prueba y las otras por antigüedad de la relación. Borrador id 3 creado contra la tanda 1. Son listas-foto, no segmentos, a propósito: un segmento se recalcula solo y después no se sabe a quién se le mandó qué. Se borran con `node brevo-sumate.js --borrar --confirmar`. **Una tanda por día, con 24 h y `node brevo-rebotes.js` en el medio**; si rebota más del 4%, frenar.

**Decisiones tomadas, para no rediscutirlas:** plan gratis; los transaccionales siguen en nodemailer/Gmail (no compiten por el cupo de 300); a la gente de Substack no se la importa, se la invita; ninguna tanda pasa de 250 para que queden mails de bienvenida disponibles ese día.

Relacionado: [[project_deploy]], [[feedback_deploy_requiere_commit]], [[feedback_workflow_lunar]], [[project_consultas_form]]
