---
name: project_titulos_egreso
description: Los títulos de egreso los emite cada persona desde /escuela/certificados/; en vivo desde el 2026-11-14 y ampliado a nueve diplomas el 2026-11-16
metadata:
  node_type: memory
  type: project
  originSessionId: aaf9d201-672d-4cbd-9e4a-bfd5f2119a45
  modified: 2026-11-16T12:00:00.000Z
---

Desde el 2026-11-14 el título de egreso lo emite cada persona desde `/escuela/certificados/` con su sesión de la escuela: completa cómo va escrito su nombre, el DNI y sus pronombres, lo ve en una vista previa, confirma, y el PDF se arma solo, se descarga y le llega por mail. Reemplaza al flujo viejo de [[project_certificados_egreso]].

**En vivo y en uso desde el 2026-11-14.** Seba comparte la URL en un grupo cerrado y ya emitieron tres personas, verificadas en vivo contra `/titulo/`: `4-1122-2601` Florencia Dyszel, `4-1122-2602` Rosanna Girini, `4-1122-2603` Ramiro Furió Boffa.

**El número es `4-1122-2601`**: el prefijo lo fija cada formación (`prefijoNumero`), después van los dos últimos dígitos del año y un correlativo de dos dígitos. El contador vive en `contadores/titulos` con la clave `<prefijo>-<año>`, para que cada formación numere por su cuenta. **El 2026-11-15 Seba lo dejó en 10 a pedido suyo: los nuevos arrancan en `4-1122-2611`.**

**Los nueve prefijos los dictó Seba el 2026-11-16** y son todos distintos, así que cada formación numera su propia serie: `4-1122` formación de 4 años, `2-1122` título intermedio (lectura), `3-1133` luna negra, `3-1122` plutón, `2-1133` saturno y luna, `2-1144` quirón, `3-1144` escucha, `3-1155` linaje, `4-1133` revoluciones solares. El primer dígito no sigue una regla deducible: no inventar uno nuevo, preguntarle.

Mientras `prefijoNumero` sea `null`, `emitirTitulo` corta con un 503, que es lo correcto: inventar un número de certificado es peor que no emitirlo.

**Pendiente chico:** el título de prueba de Seba quedó con el formato viejo (`SB-2026-0001`) y su QR no verifica, porque el chequeo de formato lo rechaza antes de consultar. Se arregla borrando ese doc de `titulos` para que pueda re-emitir.

Tres decisiones que explican la forma del código:

- **El PDF no se guarda en ningún lado.** Es determinístico a partir del registro de `titulos`, así que `descargarTitulo` lo regenera cada vez. Evita Cloud Storage, evita un blob en un doc de Firestore y, sobre todo, evita que un PDF con el DNI impreso quede en reposo en una URL.
- **`emitirTitulo` es liviano a propósito**: valida, numera, registra y encola en `envios_titulo`. El PDF del mail lo arma el trigger `enviarTitulo` con 2 GiB, igual que la carta natal. Nodemailer directo, **no** `mails_salientes`: el adjunto pasa el tope de 700 KiB de esa cola.
- **El número es lo que hace válido al título, no el PDF.** La hoja imprimible (`public/escuela/titulo/hoja.html`) es pública: cualquiera puede armarse un fragmento y ver un diploma inventado en pantalla. Lo que no puede falsificar es el número, que `/titulo/` verifica. La URL lleva además un código HMAC de `TITULO_SECRET`; sin él los números son correlativos y sería un padrón de egresadxs recorrible de a uno. **Cambiar el secreto invalida los códigos ya impresos.**

**Desde el 2026-11-16 hay nueve diplomas y una tercera plantilla.** Los ocho seminarios (lunanegra, pluton, quiron, escucha, saturnoluna, linaje, revo, lectura) usan `plantilla: 'seminario'`, que **no trae el texto escrito en `hoja.html`**: lo recibe en tres tramos (`antes`, `medio`, `cierre`) alrededor de la itálica, desde el campo `cuerpo` del config. Es así porque los ocho textos de Seba no son un molde con huecos: cambia la apertura (el seminario de / la formación en / el curso de) y cuatro tienen cierre propio. Sumar un seminario es una entrada más en `FORMACIONES_TITULO`, sin tocar la hoja.

La versión on demand acredita lo mismo que la regular: `lilith` vale igual que `lunanegra`, `pluton26` que `pluton`, `linaje` que `linaje26`.

Las otras dos plantillas (`'curso'` y `'formacion'`) quedan en la hoja; de ellas solo `'formacion'` sigue en uso, para el título de los cuatro años. Los pronombres (f/m/x) solo se preguntan cuando el título marca género: "Astróloga / Astrólogo / Astrólogx" sí, "Intérprete de Cartas Natales" no.

Quién puede emitir el título de los 4 años: tener **`escucha`** o **`linaje26`** en `usuarios/{mail}.cursos` — son las dos materias con las que se cierra la formación, así que tenerlas es la prueba. Ojo con `linaje26` y no `linaje`: el segundo es el curso suelto de la formación abierta, que cualquiera compra. El padrón `titulos_habilitados/{mail}` (`node titulos.js --habilitar <mail> formacion --confirmar` en `C:\dev\herramientas-sebabru`) queda como excepción, no como camino principal.

**`abierta: false` cierra una formación**, y es el plan de Seba para cuando las 8 personas de 2026 terminen de hacer su título. Cierra solo el camino del aula: el padrón sigue funcionando, para dejar pasar a quien llegue tarde sin reabrirlo para todos. Así nació `lectura`, cerrado. **El 2026-11-16 se abrió**: ahora es el título intermedio, con su propio texto, 28 horas y pronombres. Sus 4 egresadxs van a ver las dos cosas, el certificado viejo y este.

**El progreso de clases no llega al servidor, y por eso los diplomas no lo exigen.** "Clase reproducida" vive solo en `localStorage` (`visitadas_<pathname>`, en `escuela.js`): no cruza de dispositivo. Seba decidió el 2026-11-16 no bloquear por eso en 2026, y guardar el progreso en `usuarios/{mail}.progreso.<slug>` cuando se abran las aulas de 2027. Recién ahí el servidor puede exigir la última clase.

Desde el 2026-11-16 el menú de `/escuela/` sí linkea a `/escuela/certificados/` (grupo Egresadxs, y "Mis diplomas" en Mi cuenta); antes solo se llegaba por la URL que Seba compartía en un grupo cerrado.

Emitir dos veces corrige el título existente con el mismo número, hasta tres veces.

**Los de años anteriores van a mano**, con `node titulos.js --manual <numero> "<Nombre>" <dni> <f|m|x> --confirmar`. Esa gente no tiene cuenta ni las aulas de 2026, y su número lleva el año de su cohorte (`4-1122-2411`), así que no sale del contador. El comando registra el título (id `manual__<numero>`, sin mail), deja el PDF en `C:devscratch` y no manda nada. Los primeros dos salieron el 2026-11-15: Camelia Rud y Sol Brunello, las dos de 2024. Seba decidió que la fecha impresa sea la de emisión, no la del egreso, porque el año de la cohorte ya está en el número.

Un título a mano no queda atado a ninguna cuenta: la persona no lo puede rebajar sola, y si alguna vez tuviera cuenta con `escucha` o `linaje26` podría emitirse un duplicado con número nuevo. Es poco probable (esas son las aulas de 2026) y `--listar` lo muestra, pero conviene pedir el mail si aparece la oportunidad. **Ojo:** eso significa que un título emitido con un formato de número viejo se queda con ese número para siempre; para darle uno nuevo hay que borrar su doc de `titulos`.

La firma (`public/escuela/titulo/firma.png`) es vertical, 495x600, no apaisada como suponía el template: dimensionada por alto a 13 mm quedaba de 11 mm de ancho. Va a 24 mm con margen inferior negativo para que se apoye en la línea.

**Trampa que costó una hora:** `npm install` dentro de `functions/` (que vive en Google Drive) dejó 4152 archivos en cero, incluidos los `package.json` de `puppeteer-core` y `mercadopago`. Se arregla instalando en una carpeta fuera de `G:` y copiando con `robocopy /MIR`. No correr `npm install` directo ahí.

Relacionado: [[project_certificados_egreso]], [[feedback_deploy_requiere_commit]], [[feedback_deploy_manual_borra_cartas]], [[reference_slugs_aulas]]
