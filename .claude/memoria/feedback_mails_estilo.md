---
name: feedback-mails-estilo
description: Convenciones de los mails institucionales (voz, firma, pie, texto plano, asuntos) decididas con Seba el 2026-11-14
metadata:
  type: feedback
---

Todo mail nuevo que mande el sitio sigue estas reglas, que salieron de revisar los diez que ya existian (2026-11-14):

- **Primera persona del singular.** "Ya me llego tu pago", "te escribo", "te lo adjunto". Plural **solo** donde actua alguien mas de verdad (los mails que mandan a escribirle a Clari) o cuando el plural es inclusivo y natural ("que la reprogramemos"). Antes la mitad de los mails hablaba en plural y los firmaba "Seba": quien los recibia no sabia si le escribia una persona o una empresa.
- **Excepcion: los mails de las consultas van en plural** ("Recibimos tu pedido", "te enviamos", "avisanos"). Lo pidio Seba el 2026-11-15 al pasar la redaccion nueva de los cuatro (los dos del formulario y los dos de la reserva), y la escribio asi. No volver a pasarlos a singular sin preguntarle. El resto de los mails del sitio sigue en singular.
- **Excepcion: los asuntos de los avisos internos de las consultas van con guion, no con raya**, y en un orden fijo que pidio Seba para reconocerlos en la bandeja: `Nueva inscripcion - Online - Maria Lopez` cuando llenan el formulario y `Consulta agendada - Online - Maria Lopez - vie 12/12 16:00` cuando eligen el turno. Los arma `asuntoDeAviso()`, que saltea las piezas vacias para no dejar guiones colgando.
- **Firma `Seba`**, sin punto, en el ultimo parrafo.
- **Pie** con `pieDeMail()` en `functions/index.js`. No volver a pegar el HTML del pie a mano.
- **Texto plano siempre**, con `textoDeParrafos()`. Convierte los enlaces a "texto: direccion" — el replace que habia antes tiraba el href. La cola de mails lo acepta como `texto`; `transporter.sendMail` como `text`.
- **Asunto**: `Lo que es — dato variable`, con raya. "Tu acceso al curso — Luna Negra". Sin raya cuando no hay dato variable.
- Se dice **"mail"**, no "correo".
- **El saludo lleva el nombre solo si hay nombre**; si no, "Hola:" pelado. Nunca un default como `|| 'hola'`, que producia "Hola, hola:".
- El respaldo es **"respondé este mail"** (el remitente es info@sebabru.com), no "escribinos a info@".

Lo que **no** se toca: la "x" inclusiva de las plantillas de Brevo ("Bienvenidx") es decision de Seba. Queda solo ahi, no en los transaccionales.

Ver [[project-mailing-brevo]] y [[feedback-no-tocar-texto]].
