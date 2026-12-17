---
name: gcloud-instalado
description: gcloud y gsutil viven en C:\dev\gsdk (instalados 02/12/2026); el instalador oficial falla por enlaces simbolicos y falta correr gcloud auth login
metadata:
  node_type: memory
  type: reference
  originSessionId: bfd039f8-a242-4cec-a5c8-fdd0792bea33
  modified: 2026-12-06T14:10:15.723Z
---

**gcloud 594.0.1 y gsutil 5.38 estan en `C:\dev\gsdk\google-cloud-sdk\`**, con
su propio Python incluido (no usa el `C:\Python313` del sistema). El `bin` ya
esta en el PATH de usuario, pero **una terminal abierta antes del 02/12/2026 no
lo ve**: ahi hay que llamarlo por la ruta,
`C:\dev\gsdk\google-cloud-sdk\bin\gcloud.cmd`.

**En PowerShell hay que escribir `gcloud.cmd`, con el `.cmd`.** PowerShell
resuelve `gcloud` al `gcloud.ps1` del `bin`, y los scripts `.ps1` estan en
`Restricted` (las cinco politicas en `Undefined`, el default de Windows), asi
que el comando pelado muere con un `PSSecurityException` que **no tiene nada que
ver con el SDK**. Decision de Seba del 06/12/2026: no se renombra el `.ps1` ni
se afloja la politica; se escribe `.cmd` y listo. `gsutil` no tiene el problema
(no existe `gsutil.ps1`, solo `gsutil-ps.ps1`), pero conviene escribir
`gsutil.cmd` igual.

**Autenticado el 06/12/2026** como `sebruz@gmail.com`, proyecto
`sebabru-e5563`. El `auth login` abre el navegador, asi que **lo tiene que
correr Seba**: en una terminal no interactiva se cuelga esperando. La sesion de
la CLI de `firebase` **no se comparte** con gcloud, y la cuenta de servicio de
`functions/.env` es de Sheets: no sirve de atajo.

**Por que fallaba el instalador oficial, que es lo que costo tiempo.** No es el
largo de las rutas ni `LongPathsEnabled = 0`: el ZIP del SDK trae **enlaces
simbolicos** (los `docs/index.rst` de varios paquetes de `gsutil` y los
certificados de test de `requests`) y Windows no los deja crear sin permisos
elevados. El instalador NSIS
(`GoogleCloudSDKInstaller.exe`, que es un bootstrapper que baja el SDK en el
momento) corta ahi. La ruta que si funciona es el ZIP con Python incluido,
`https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-cli-windows-x86_64-bundled-python.zip`,
extraido con el **`tar.exe` de Windows** (`C:\WINDOWS\system32\tar.exe`, que es
bsdtar y lee ZIP) y no con el `tar` de Git Bash, que es GNU y no lee ZIP.
Fallan 6 archivos, los seis enlaces simbolicos, y los seis son documentacion y
fixtures de test: el SDK anda igual.

Con esto quedan al alcance los dos pasos manuales que `CLAUDE.md` tiene
pendientes desde hace semanas:
`gcloud firestore fields ttls update expira --collection-group=datos_sin_procesar --enable-ttl --database=cursos`
y el mismo para `padron_pendientes`. **El `--database=cursos` no es opcional.**
Ver [[project_deploy]].
