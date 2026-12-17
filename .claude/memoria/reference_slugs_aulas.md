---
name: reference_slugs_aulas
description: "Que slug es cada aula, sobre todo los pares de nombre parecido entre cursada regular y escuela abierta"
metadata:
  node_type: memory
  type: reference
  originSessionId: 3f5f9034-9248-47b2-b105-18f4b2ba5737
  modified: 2026-10-15T19:45:45.427Z
---

Varios cursos existen en dos versiones con nombres casi iguales: la cursada regular (`/escuela/<slug>/`, acceso otorgado a mano) y la version on demand de la escuela abierta (`/escuela/abierta/<slug>/`, con checkout). **"On demand" siempre significa la abierta.**

| El usuario dice | Regular | Abierta (on demand) |
|---|---|---|
| Luna Negra / Lilith | `lunanegra` | **`lilith`** ("Luna Negra · Lilith en la carta natal") |
| Pluton | `pluton` | **`pluton26`** ("Plutón (On Demand)") |
| La Luna | `lunas26` ("La Luna en la carta natal 2026") | **`luna`** |
| Linaje | `linaje2026` (todavia no existe, viene en 2026) | **`linaje`** (2025) |

Otras abiertas sin par: `tarot`, `signos`, `casas`. Otras regulares: `revo`, `quiron`, `planetas`, `saturnoluna`, `escucha`, `cosito`, `introduccion`, `lectura`.

**Trampa: el sufijo "26" NO indica modalidad, y esta invertido entre casos.** En `pluton` (regular) / `pluton26` (abierta) el sufijo marca la abierta; en `lunas26` (regular) / `luna` (abierta) marca la regular. No deducir la modalidad del nombre: mirar en que carpeta vive el `index.html`.

**Esto va a empeorar en 2027:** el usuario avisó (2026-10) que los cursos de formacion regular tambien van a tener version duplicada, empezando por `linaje2026` (regular) junto a `linaje` (abierta, 2025). Antes de crear el proximo par conviene acordar una convencion y, sobre todo, mostrar la ruta del aula al lado del nombre en el desplegable del panel admin, que es donde los dos se ven iguales y donde un error pisa el array de videos del curso equivocado.

Los nombres largos de cada slug estan en el array `CURSOS` de `public/escuela/admin/index.html`, que es lo que alimenta los desplegables del panel. Un curso que no este ahi no aparece en el admin.

**Como desambiguar sin preguntar:** mirar cual de los dos candidatos tiene la cantidad de clases que el usuario esta pasando, y cual sigue en YouTube si el pedido es "pasarlo a Bunny" (las regulares ya estan todas en Bunny). Ver [[reference_bunny_upload_tools]].

## Videos compartidos entre aulas (a proposito)

Las ultimas 5 entradas de `lectura` son los mismos videos que las ultimas de `introduccion` (`2D8-3QL40m8`, `cdf640de`, `8899e332`, `cdb6ebb9`, `b9973d33`): son los videos de casas de primer año, que el usuario dio como material complementario en los dos cursos. **No es un error de carga, confirmado 2026-10-24.**

Tambien quedan a proposito sin proteger algunos materiales complementarios: 1 GUID de Bunny en `introduccion` y 8 videos de YouTube entre las dos aulas. Son material, no clases, y el usuario dijo explicitamente que no le importa que esten a la vista. Las 35 clases si estan en Firestore desde la migracion del 2026-10-24.
