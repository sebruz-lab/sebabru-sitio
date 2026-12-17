---
name: project-agendador
description: "Agendador propio de consultas en /consultas/agenda/, en vivo desde 2026-11-13; cómo entra a Google Calendar y qué hay que saber para tocarlo"
metadata:
  node_type: memory
  type: project
  originSessionId: 6ced3477-f48e-4ff7-b418-3dc23df4ed22
  modified: 2026-11-13T23:15:08.552Z
---

El agendador propio reemplaza al enlace de Google Appointment Schedules.
**En vivo desde el 2026-11-13** (commit `70e4de0`). Plan en
`C:\Users\sebru\.claude\plans\y-tengo-ganas-de-shiny-hejlsberg.md`.

Dos entradas: `/consultas/agenda/?p=&t=` (enlace firmado con `AGENDA_SECRET`,
va al paso 2 del formulario **y** dentro del mail de confirmación, para quien
prefiere elegir más tarde; no vence) y `/consultas/agenda/` a secas, que pide
solo nombre, mail y teléfono, para segundas sesiones. Panel en
`/consultas/admin/`. Sin pago previo; el bloque de pago del formulario quedó igual.

**Google Calendar entra por delegación de dominio, no por calendario
compartido.** `info@sebabru.com` es Workspace y la política del dominio solo
deja compartir calendarios con direcciones externas como "libre/ocupado": el
desplegable de permisos aparece con todo lo demás en gris, así que una cuenta
de servicio nunca podría escribir. La delegación está autorizada con el ID de
cliente `104032859819508341501` y el ámbito `.../auth/calendar`; la cuenta de
servicio actúa como `info@sebabru.com` (`AGENDA_IMPERSONAR`). Gracias a eso
también crea un **Meet por sesión** y manda la **invitación de Google** a quien
reserva — las dos cosas que una cuenta de servicio suelta no puede hacer.
Los turnos van al calendario **"Sebas Bru Consultas"**, que es el calendario
principal de `info@sebabru.com`. Ojo: `sebruz@gmail.com` **no** está compartido
con la cuenta de servicio, y `primary` sería el calendario de la propia cuenta
de servicio (vacío: ofrecería todos los horarios como libres).

El id de cada turno sale del horario (`agenda_turnos/2026-12-03T16-00`), así el
segundo `create()` del mismo hueco falla con code 6: mismo truco que
`pagos_procesados`. Probado disparando dos reservas en paralelo.

Las cuatro colecciones `agenda_*` están cerradas al cliente en
`firestore.rules`; el panel pasa por `adminAgenda`, que verifica el claim
`admin` (lo pone `fijarClaimsAdmin`).

**Trampas del deploy de estas functions**, las dos pagadas el 2026-11-13:

1. `npm install` falla con `EBADF` en esta carpeta porque está en Google Drive.
   `@googleapis/calendar` se instaló en una carpeta temporal y se copió a
   `functions/node_modules` a mano. El lockfile sí se puede actualizar con
   `npm install --package-lock-only`, y **hay que hacerlo**: el build en la nube
   corre `npm ci` y falla con "Missing: ... from lock file".
2. Una function HTTP **nueva** ya no queda pública: Firebase le pone el permiso
   de invocación solo al **crearla**. Si un primer deploy falló en el build, el
   segundo es un "update" y la deja privada (403 a todo el mundo). Se arregla
   borrándolas (`firebase functions:delete`) y volviéndolas a crear.

**El panel tiene vista previa** (pestana "Vista previa", desde el 2026-11-14):
trae la pagina publica de verdad en un iframe, no una copia. Para abrirla
hace falta un pedido, asi que `adminAgenda` tiene la accion `previsualizar`,
que crea uno fijo y unico, `agenda_pedidos/previsualizacion`, con
`origen: 'previsualizacion'`; `reservarTurno` y `cancelarTurno` lo rechazan
con 403 `es_previsualizacion`, y la pagina, cuando ve ese origen, apaga el
boton de confirmar y no manda nada a Analytics. El calculo de los horarios
vive en `slotsVisibles()`, compartido con `disponibilidad`: si se bifurcan,
la vista previa deja de servir para lo unico que sirve.

**Los `<select>` sobre fondo oscuro necesitan su regla `option`.** El sistema
dibuja la lista desplegable con el `background` del select: si es
`rgba(255,255,255,0.05)`, le queda blanco y la letra blanca desaparece. La
regla `select option { background: #12141d; color: #fff; }` esta en
`formulario.html`, en `escuela/admin` y ahora en la agenda; `color-scheme:
dark` arregla ademas los calendarios de los `input type=date`.

Los mails del turno van por la cola `mails_salientes` (`functions/mails.js`,
`encolarMail`), no en línea. Ver [[project_consultas_form]],
[[feedback_deploy_requiere_commit]] y [[feedback_deploy_functions_timeout]].

## Encuentros habituales, frecuencias y extras (27/11/2026)

**En vivo.** Siete cambios, en el commit `870e971`:

- El horario de quien viene siempre se protege **por regla** (día + hora +
  frecuencia de cada serie activa), no por tener el turno materializado. Antes
  valía hasta `ventanaSeriesDias` (60), el mismo número que `ventanaDias`.
- Frecuencia **semanal o quincenal** en todo lo que se repite, y una franja de
  la semana puede ser **solo para un tipo**: así se arma el viernes de
  sesiones y el viernes de consultas, que es el caso real de Seba.
- El **admin puede superponer**, el público no. Alta de turno a mano
  (`crearTurno`), que no existía.
- Los extras pasaron a **Disponibilidad**, se **editan** desde la lista, y
  tomar uno **cierra los otros del mismo día**.
- En `/consultas/agenda/`, el bloque de extras es más grande y lleva el
  **WhatsApp de Clari** abajo; ya no desaparece cuando no hay extras.

**Los 17 encuentros de años vivían en Google Calendar** como eventos repetidos
puestos a mano, con duraciones de 55, 60, 75 y 120 minutos, y **15 sin mail**.
`node agenda-detectar.js` en `C:\dev\herramientas-sebabru` los lee e imprime
la lista para pegar en el panel (Sesiones → Importar); el lote está en
`C:\dev\herramientas-sebabru\lotes\encuentros-habituales.json`.

**Why:** el detalle de por qué cada cosa es así (y las cinco trampas que
costaron tiempo) está en la sección "El agendador de consultas" de
`CLAUDE.md`, que es la fuente.

**How to apply:** antes de tocar el agendador, leer esa sección. Y los tests
se corren con `node --test functions/agenda-motor.test.js`, **nunca** con
`node --test functions/`: el segundo reporta "fail 0" aunque adentro haya
tests rojos.

## 27/11/2026 — los encuentros habituales, segunda vuelta

Las 17 personas que Seba ve siempre ya viven en `agenda_series` y el sistema
les crea un evento por encuentro. Lo que se agrego ese dia:

- **El espacio de un habitual se ofrece cuando queda libre.** Su dia y hora
  son horario de trabajo de Seba, caiga o no esa persona esa semana; dos
  espacios de una hora pegados y libres son una consulta de dos. La regla que
  protege el horario dejo de aplicarse a las ocurrencias que ya tienen turno,
  asi que un encuentro cancelado o movido ya no tapa su horario viejo.
- **Todos los encuentros duran 60 minutos** (pedido de Seba). Antes habia de
  50, 55, 60 y 75.
- **El enlace personal mueve cualquier encuentro futuro**, no solo el proximo,
  y muestra los extraordinarios en naranja dentro del calendario.

Tres trampas que costaron una tarde y conviene no repetir:

1. **Una serie sin `tipo` se protegia como consulta de dos horas** y se
   materializaba como sesion de una. El espacio de Belen tapaba hasta las
   10:00 un calendario vacio y rechazaba a la persona de las 09:30.
2. **El cartel "Tenes cambios sin publicar" estuvo siempre a la vista** por un
   `display: flex` que le gana al atributo `hidden`. No era que hubiera
   cambios pendientes.
3. **Mover una repeticion en Google Calendar con "este y los siguientes" crea
   una serie nueva con otro id**, asi que el `recurrenciaExterna` anotado
   apunta a una repeticion muerta. Y las ocurrencias editadas a mano
   sobreviven al UNTIL. Para auditarlo:
   `node _auditar-series.js` en `C:\dev\herramientas-sebabru`.
