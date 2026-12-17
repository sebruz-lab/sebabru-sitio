---
name: project-husos-argentina
description: Por que la calculadora corrige los husos de Argentina 1990-1993 y como se avisa lo que no se puede corregir
metadata:
  node_type: memory
  type: project
  originSessionId: 3919ea06-9dbe-46d7-bb01-56f8dddc9997
  modified: 2026-11-11T01:27:24.701Z
---

En `C:\dev\tucarta` las correcciones a tzdata van declaradas en
`time/correcciones.js` y los avisos que no cambian la hora en `time/avisos.js`,
cada uno con su motivo y sus fuentes. LIVE desde 2026-11-10 en v1.18.3.

El criterio, que Seba fijo explicitamente: **llegar a lo que marcaban los
relojes de quienes anotaron esos nacimientos**, no ser fiel a Solar Fire ni a
IANA. Lo que le da peso al atlas de ACS (el que consulta Solar Fire) es que
tzdata lo cita como su fuente para todo lo anterior a 1992 y despues lo
simplifico agrupando provincias en una zona sola.

Y la regla de forma, tambien de Seba: **no romper ni rehacer zonas**. Nada de
inventar nombres que no existen en IANA ni remapear el indice de lugares: donde
no se puede calcular, se avisa. Las excepciones, las menos posibles.

Que se corrigio: Cordoba, Salta, Tucuman y Catamarca (con Chubut) a -3 en el
invierno del 91; esas mas La Rioja sin horario de verano en los veranos 91-92 y
92-93 (Jujuy tambien en el 92-93, San Juan en los dos, Salta/Tucuman/Catamarca
tambien en el 90-91); y La Rioja en -4 hasta el 18/5/1991 y no hasta el 7/5.
Que NO: Mendoza y San Luis (ley mendocina 5566), la ventana del 1/3 al 7/5/1991
de San Juan, y el verano 90-91 de la zona Cordoba.

Toda hora distinta de la oficial argentina se avisa como horario provincial.
Se compara contra `America/Argentina/Buenos_Aires`, que lleva la hora oficial y
nunca se aparto, en lugar de mantener una segunda tabla.

Tres trampas del archivo de husos, por si se vuelve a tocar:
- Las correcciones tienen que alcanzar a los **alias** (`America/Rosario` sale
  de `America/Argentina/Cordoba`), o el alias se publica sin corregir.
- `localAUtc` junta los husos candidatos por offset total, asi que dos tramos
  con el mismo huso y distinta marca se pisan. Se resuelve leyendo el tramo del
  instante final, no el ultimo probado.
- Los textos de `time/avisos.js` los ve la gente: van **con acentos**, a
  diferencia de los comentarios del proyecto.

Los avisos salen solo en la provincia afectada, no en toda la zona: el indice de
lugares guarda la provincia y las cartas tambien (CAMPOS_LUGAR en
`ui/miscartas.js`). Con coordenadas cargadas a mano no hay provincia y no se
avisa.

Falta pedirle a Seba: Mendoza y San Luis el 11/6 de 1990, 1991 y 1992 para
confirmar la ley 5566, y las seis provincias de la zona Cordoba sin consultar
(Santa Fe, Santiago del Estero, Chaco, Corrientes, Formosa y Misiones) en el
verano 90-91, que es el unico tramo resuelto por pronostico.

Los mails a `tz@iana.org` estan en `notas/`, y Seba los manda desde
**info@sebabru.com** (no desde Gmail: esa casilla no se ve desde aca). El
primero salio el 2026-11-10 y el segundo el 2026-11-11, con los datos por
provincia y el pedido de separar Santiago del Estero. **La lista no contesto
ninguno de los dos**, y el segundo parece no haber entrado al archivo publico.

El 2026-12-01 contesto en privado **Alois Treindl** (Astrodienst): el silencio
es lo esperable, **Solar Fire no es una fuente respetable** para esa comunidad,
y lo que pesa son **textos de leyes y decretos argentinos y recortes de
diarios**. Tambien paso el contacto de Alejandra Eusebi, que en 2024 le
prometio un barrido de fuentes oficiales y no lo cumplio. Las dos respuestas
quedaron redactadas en `notas/mail-tz-lista-2.txt` (para la lista, con copia a
el) y `notas/mail-alois-respuesta.txt` (privada).

**El relevamiento de fuentes primarias esta en
`notas/husos-fuentes-primarias.md`** y es el documento a leer antes de volver a
discutir husos de Argentina. Lo decisivo: el horario de verano 1988-1993 se
apoya en **cuatro decretos nacionales** (1749/88, 295/89, 1074/89 y 2097/93) y
**ninguno nombra una sola provincia**, igual que la tabla de Hidrografia Naval,
que en toda su extension tiene una unica salvedad provincial (la nota al pie de
2009). O sea que cada -04 de 1991 es un apartamiento provincial que pide prueba
a nivel provincia -- y eso corta para los dos lados.

Auditadas nuestras propias correcciones contra las normas provinciales
aparecieron **tres errores de una hora, los tres en Catamarca**, y en uno de
ellos (3/3 al 5/5 de 1991) **tzdata tenia razon y nuestra correccion lo
empeora**. **Ninguna hora se cambio**, por decision de Seba: la zona de
Catamarca tambien cubre Chubut, al que ninguna ley catamarquena alcanza, asi
que arreglar una provincia romperia la otra -- la misma trampa que le estamos
senalando a tzdata, ahora en contra nuestra. Se avisa en la provincia: 14
avisos nuevos en `time/avisos.js` (16 en total), con dos voces -- donde hay
norma el aviso reconoce la falla y dice de que lado esta la hora, y donde la
prensa y el atlas empatan dice que el dato esta en disputa. En vivo en la
v1.25.2 (2026-12-01).

**Ojo con `Catamarca2`: es una zona dummy, no el atlas de Astrodienst**
(cotejado el 06/12/2026, corregido el 10/12 con la aclaracion de Alois).
Astrodienst publica sus agregados a tzdata en
`https://github.com/JuDescartes/tzhist/blob/main/tzhist_world.txt`, y en toda la
seccion Argentina la unica zona propia es `America/Argentina/Catamarca2` --
justo la provincia de los tres errores --, **pero esta "prepared for future use"
y no se usa**, con el nombre deliberadamente fuera de las reglas: quedo
reservada para cuando Eusebi mandara mas datos, que nunca llegaron. Asi que
**no dice nada sobre los datos que ellos usan**. Lo que si vale, y es mas chico:
guarda **la lectura de Eusebi**, y esa lectura coincide con la ley en dos de
nuestros tres tramos (el corte del 11/11/1990 y el -04 del 3/3 al 5/5/1991, que
es donde tzdata tenia razon y nuestra correccion empeoraba la hora); en el
tercero no. Es evidencia sobre su material, no una verificacion. Detalle en las
secciones 9 y 10 de `notas/husos-fuentes-primarias.md`.

**El camino de salida es partir Chubut, y no pide inventar un nombre.** La zona
`America/Argentina/Catamarca` carga **dos provincias en una linea** (CT y CH),
y por eso no se puede corregir sin romper Chubut. Pero
`America/Argentina/ComodRivadavia` **ya existe como `Link`** a esa zona en
`backward`, y Comodoro Rivadavia es la ciudad mas poblada de Chubut: volverlo
`Zone` cumple la regla de nombres de tzdata usando un nombre que la base ya
tiene. Es lo que se le propuso a Alois el 10/12/2026, junto con escribir las dos
tablas en formato tzdata y el ofrecimiento de mapear las localidades de
Argentina entera.

**El posteo del 01/12 salio mal, y se repuso.** Se compuso como respuesta al
mail privado de Alois, asi que el arrastre de comillas de Gmail publico ese mail
entero en el archivo de la lista, con su direccion y la de Alejandra Eusebi.
Alois reclamo el 04/12; el 06/12 salieron el pedido a `tz-owner@iana.org` y la
disculpa. **Verificado el 10/12: el mensaje ya no esta (404) y el indice de
diciembre no lista el hilo ni ninguna direccion.** Lo unico publicado sigue
siendo el original del 10/11, que no cita nada. Con la remocion se fue tambien
la contribucion tecnica: **el dato de Catamarca no esta en tzdata** y hace falta
un mensaje nuevo. Se decidio no postear nada mas en el momento y no escribirle a
Alejandra. La leccion, en [[feedback-lista-publica-mail-nuevo]].