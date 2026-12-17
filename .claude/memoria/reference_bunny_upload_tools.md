---
name: reference_bunny_upload_tools
description: "Herramientas locales para subir clases a Bunny Stream (TUS, desde Drive, y OAuth para esquivar la cuota de Drive) y el flujo semanal de agregar una clase nueva a un aula"
metadata:
  node_type: memory
  type: reference
  originSessionId: 3f5f9034-9248-47b2-b105-18f4b2ba5737
  modified: 2026-10-15T13:42:42.422Z
---

Las clases (4 por semana) se graban en `D:\Videos Clases` (archivos `AAAA-MM-DD HH-MM-SS.mp4`, 1-5GB; hay una subcarpeta `Zoom` que se ignora). Las herramientas viven FUERA del repo y fuera de Drive, en `C:\Users\sebru\bunny-upload\` (adentro de la carpeta de Drive `npm install` falla por bloqueos de sincronizacion). Biblioteca Stream 615375; las claves estan en el `.env` de esa carpeta (nunca en el repo ni en memoria).

- `subir-video.js "archivo.mp4" "Titulo"`: sube por TUS con reintentos, barra de progreso, bloquea la suspension de Windows, no duplica si se reintenta. Imprime el GUID apenas arranca.
- `traer-de-drive.js "LINK-DRIVE" "Titulo"`: le pide a Bunny que descargue desde Drive, server a server.
- `autorizar-drive.js`: se corre UNA vez; flujo OAuth que guarda `GOOGLE_REFRESH_TOKEN` en el `.env`.

**La cuota de descarga de Drive (2026-10-15).** Bajar varios videos grandes seguidos por link publico agota una cuota no documentada: Drive devuelve HTML con "Too many users have viewed or downloaded this file recently" y se libera recien a las ~24h. Verificado: **es por cuenta, no por archivo** (quedaron bloqueados archivos bajados una sola vez), asi que copiar el archivo en Drive NO sirve. Se dispara alrededor de los ~17GB en una tanda.

**La solucion, probada y funcionando:** el `fetch` de Bunny acepta un campo `headers` en el body, asi que se le pasa `Authorization: Bearer <token>` y se pide el archivo a `https://www.googleapis.com/drive/v3/files/<ID>?alt=media&acknowledgeAbuse=true` en vez del link publico. Eso no toca el endpoint publico y por lo tanto no toca su cuota. `traer-de-drive.js` usa este camino si hay `GOOGLE_CLIENT_ID`/`SECRET`/`REFRESH_TOKEN` en el `.env`, y si no cae al link publico. **Probado con la cuota activa: el link publico daba error y la via autenticada bajo 2,95GB y 4,76GB sin problema.**

Dos cosas que resultaron distintas de lo que decia la documentacion: alcanza con una cuenta con permiso de **editor**, no hace falta ser duenio del archivo; y `acknowledgeAbuse=true` funciono igual, aunque Google lo documenta como exclusivo del duenio.

**Flujo de una clase nueva:** (1) yo agrego el `<article class="clase-item">` con el iframe VACIO en el HTML del aula, commiteo y pusheo (ver [[feedback_deploy_requiere_commit]]); (2) el usuario pega el GUID en el panel admin (Videos de curso -> "Agregar clase", usa arrayUnion, agrega al final; el orden sigue el orden del DOM, incluidos los "Encuentro practico" desplegables, que no llevan numero visible pero SI consumen una posicion del array). Yo no escribo en Firestore (ver [[feedback_videos_curso_manual]]); si leo, con el refresh token del firebase CLI.

**Cuidado al escribir scripts desde Bash:** los heredocs con rutas de Windows (`\\` seguido de digitos) se corrompen; usar la herramienta Write. Y `execSync` en Windows pasa por `cmd.exe`, que se come el `^` de `commit^` en git: usar `commit~1` o `execFileSync`.
