---
name: feedback-lista-publica-mail-nuevo
description: "Un mail a una lista publica se compone de cero, nunca como respuesta a uno privado, y un borrador no lleva direcciones de terceros"
metadata:
  node_type: memory
  type: feedback
  originSessionId: 4f8f8976-30d8-4067-a92b-c60eb7d23039
  modified: 2026-12-07T01:02:15.342Z
---

Todo mensaje destinado a una **lista publica** (o a cualquier lugar archivado y
indexable) se compone como **mensaje nuevo**. Nunca como respuesta a un mail
privado, y nunca con un reenvio encima.

**Why:** el 01/12/2026 Seba posteo a `tz@iana.org` contestando el mail privado
de Alois Treindl (Astrodienst). El arrastre de comillas de Gmail se llevo al
archivo publico el mail entero de Alois, su direccion, y el PS con la direccion
de Alejandra Eusebi, que ni siquiera era parte del intercambio. Alois reclamo
el 04/12: "I was shocked to see that". El archivo de la lista sale con
`INDEX, FOLLOW`, o sea indexable, y las paginas de Mailman 3 son permanentes.
El cuerpo tecnico estaba impecable: el dano fue solo el arrastre.

**How to apply:**

- En todo borrador para una lista publica, el archivo arranca con este
  encabezado, y se escribe aunque parezca obvio:

      # Se compone como mensaje NUEVO. Nunca como respuesta a un mail privado:
      # el arrastre de comillas publica lo que no corresponde.
      # Destinatarios: solo los de la linea To:. Ninguna direccion de terceros
      # va escrita en el cuerpo.

- **Un borrador no lleva ninguna direccion de terceros**, ni siquiera en un
  `Cc:` con un marcador tipo `<[su direccion]>`: ese Cc fue parte de lo que
  indujo el error. Si hay que escribirle a alguien mas, es otro mensaje.
  Las unicas arrobas aceptables son la linea `To:`, una direccion de rol
  (`tz-owner@iana.org`), una URL o un Message-ID.
- Verificacion antes de dar un borrador por listo:
  `grep -nE "@|\(a\)" C:/dev/tucarta-notas/mail-*.txt`, y justificar cada
  linea que salga. Los borradores viven ahi, fuera del repo publico (ver
  [[reference-notas-tucarta]]).
- **En una respuesta se cita como maximo el ultimo mail, nunca la cola entera**
  (pedido de Alois, 11/12/2026: "avoid dragging along a queue of quoted earlier
  mails in a reply"). Es la segunda correccion de forma que hizo por lo mismo:
  la cola arrastrada es lo que publico su mail en el archivo de IANA, y aun sin
  publicarse es mala educacion en una lista tecnica.
- Lo que se recibe en privado no se cita ni se reenvia a ningun lado sin
  pedirle permiso antes a quien lo escribio. Que el contenido sea tecnico y
  util no cambia nada: la decision de hacerlo publico es de quien lo escribio.

Reparacion, por si sirve de molde: pedido de redaccion a los administradores de
la lista (`tz-owner@iana.org`) nombrando URL y Message-ID y pidiendo conservar
el cuerpo tecnico, mas una disculpa privada sin "pero" y sin usarla de vehiculo
para nada. Ver [[project-husos-argentina]].
