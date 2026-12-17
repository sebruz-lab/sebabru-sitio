---
name: project-dmarc
description: "Autenticacion de mail de sebabru.com - quien manda, linea de base de los reportes y el paso pendiente a p=reject"
metadata:
  node_type: memory
  type: project
  originSessionId: 36c8324e-751f-4be2-9c11-026243cacf92
  modified: 2026-11-14T15:23:59.749Z
---

El DNS de sebabru.com lo maneja **Hostinger** (`ns1/ns2.dns-parking.com`): hPanel -> Dominios -> Zona DNS. El registro de la politica es el TXT `_dmarc`.

Quien manda mail como sebabru.com, y nadie mas:
- **Brevo** (el mailing, ver [[project-mailing-brevo]]): IPs 77.32.148.x, DKIM selector `brevo1`, y el envelope sale por **`em.sebabru.com`**, que tiene su propio SPF (`include:spf.brevo.com -all`). **Por eso Brevo no va en el SPF raiz** — si alguna vez parece que falta, no falta.
- **Firebase Auth** (el "olvide mi contrasena" de la escuela: escuela.js, abierta, lilith): lo manda Firebase, no nuestro codigo. **Sale de `noreply@sebabru-e5563.firebaseapp.com`** (comprobado el 2026-11-14 pidiendo un reseteo): el remitente no es del dominio, asi que la politica de sebabru.com no lo alcanza y nunca va a aparecer en un reporte. El SPF (`include:_spf.firebasemail.com`) y los DKIM `firebase1/2._domainkey` estan puestos y sin usar: quedaron de un remitente propio que se preparo y nunca se activo. Si algun dia se activa, ese mail **si** pasa a estar bajo la politica (pasaria bien, pero no hacerlo el mismo dia que se endurece).
**Estado del mail de Firebase (2026-11-15)**: sale en castellano desde que `public/escuela/firebase.js` pone `auth.languageCode = "es"` — es la plantilla traducida por defecto de Google, no una nuestra. La consola **no deja editar las plantillas**: tira "Por el momento, no se pueden actualizar las plantillas de correo electronico de este proyecto. Comunicate con Asistencia de Firebase". Ese mensaje no esta documentado; las dos hipotesis son la verificacion del dominio personalizado en curso (se arranco ese mismo dia, los 4 registros DNS ya estaban bien y las claves DKIM publicadas) o un bloqueo del proyecto que solo levanta Soporte. Seba lo deja para mas adelante. El texto en castellano que habiamos redactado quedo sin usar.

- **Google Calendar** manda la invitacion del turno agendado (`sendUpdates: all`), pero con remitente de Google: la politica de sebabru.com no lo alcanza.
- **Google** (los transaccionales por nodemailer/Gmail): IPs 209.85.x, DKIM selector `google`, SPF `sebabru.com`.

Los reportes agregados van a **info@sebabru.com** (el `rua=`), no a sebruz@gmail.com: ahi no se encuentran buscando.

**Linea de base, reporte de Google del 13/11/2026**: 71 mails, 100% pass en DKIM y SPF, cero IPs desconocidas.

**Hecho**: Seba puso `p=quarantine; sp=quarantine; np=reject` el 2026-11-14 (verificado en el DNS el 2026-11-15).

**Pendiente**: pasar a `p=reject` **a partir del 2026-11-28** si los reportes siguen limpios. Dejar `sp=reject` y no tocar adkim/aspf.

Dos cosas al leer un reporte, que ya confundieron una vez:
- `policy_published` muestra la politica que el receptor leyo **mientras** recibia esos mails, no la de hoy: el reporte del 14/11 seguia diciendo `p=none` aunque el registro ya estaba cambiado.
- `disposition` va a seguir diciendo `none` aunque la politica sea `quarantine`: la cuarentena solo se aplica a lo que falla, y no falla nada.

Reportes leidos: 13/11 (71 mails, Brevo + Google) y 14/11 (15 mails, solo Google; ese dia no salio mailing). Todos pass.

**No pasar adkim/aspf a estricto**: con `aspf=s` el SPF de Brevo (`em.sebabru.com`) dejaria de alinear con el dominio raiz.
