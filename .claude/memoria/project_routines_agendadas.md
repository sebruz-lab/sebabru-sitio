---
name: project_routines_agendadas
description: "Las routines (agentes agendados en la nube) que recuerdan los pendientes con fecha, creadas el 2026-11-19"
metadata:
  type: project
---

Desde el **2026-11-19** los pendientes con fecha fija estan agendados como
**routines**: agentes que corren en la nube de Anthropic en una fecha dada,
sin que la computadora de Seba este prendida. Se administran con la herramienta
`RemoteTrigger` o en https://claude.ai/code/routines

Las tres que hay. Las dos primeras son de una sola vez (`run_once_at`); la
tercera es la primera recurrente:

- **`trig_01K8DPq1v1qazsKrXkU2gCn6`** — "DMARC: pasar a p=reject".
  Sabado 28/11/2026, 9:00 ART. Consulta el TXT `_dmarc` con `dig`, busca los
  reportes agregados en Gmail desde el 14/11 y manda un mail con la
  recomendacion. Autocontenida: no necesita el repo. Ver [[project_dmarc]].
- **`trig_019neTVnHuX4f7JmMjiW8rpd`** — "Revision de CrUX y Search Console".
  Miercoles 16/12/2026, 9:00 ART. Mide CrUX por la API publica de PageSpeed,
  compara contra la linea de base del 18/11 y le pide a Seba los tres exports de
  Search Console. Lee `PLAN-SEO.md` del repo **si** puede clonarlo, y si no
  sigue con la linea de base escrita adentro del propio recordatorio.
- **`trig_01K7ETMYMfzFDVVTU2P6ezRL`** — "Vigilancia de textos copiados".
  **Recurrente**: el 1 de cada mes a las 9:00 ART (cron `0 12 1 * *`), desde el
  01/12/2026. Elige 5 de 16 frases literales de los textos de astrologia y las
  busca entre comillas en la web. **Si no encuentra nada NO manda mail**: el
  silencio es el resultado esperado, para que el dia que llegue un mail
  signifique algo. Pero **si falla si escribe**, para que un mes roto no se
  confunda con un mes limpio. Linea de base del 22/11/2026: cuatro frases
  probadas, cero copias en toda la web.

  Dos decisiones que tiene adentro y conviene no deshacer: las 16 frases van
  **escritas en el prompt** (por el punto 3 de aca abajo), y el prompt le exige
  **abrir cada pagina con WebFetch para verificar la frase literal** antes de
  reportarla, porque el buscador devuelve resultados tematicamente parecidos
  que no contienen la frase. Un falso positivo es peor que no avisar.

**Tres cosas que conviene saber antes de crear otra:**

1. **ART es UTC-3 sin horario de verano**, asi que las 9:00 de Buenos Aires son
   las 12:00 UTC. El cron y el `run_once_at` siempre van en UTC.
2. **No hay PushNotification en la nube.** El `allowed_tools` que el servidor le
   pone a una routine no la incluye, asi que **el unico canal que llega es el
   mail** por el conector de Gmail. No prometer notificacion push.
3. **GitHub SI esta conectado, y una routine clona el repo sin problema.**
   Comprobado el 22/11/2026 con la cuenta `info@sebabru.com`: una sesion en la
   nube con `sources: [{git_repository: ...}]` clono
   `sebruz-lab/sebabru-sitio` en `/home/user/sebabru-sitio` en 2 segundos, con
   `origin` bien puesto y el ultimo commit del dia. Lo que hay que acordarse es
   poner el `sources`: **sin el, la routine corre sin repo y no avisa**. Las dos
   routines de noviembre (DMARC y CrUX) se crearon sin `sources` por una nota
   vieja que decia lo contrario, asi que no leen `PLAN-SEO.md`.
   La forma de comprobarlo en dos minutos, sin esperar al cron: crear una
   routine de un solo uso con `run_once_at` lejano y el `sources` puesto,
   dispararla con `RemoteTrigger action: "run"`, y leer el log con `list_runs` +
   `get_run_log`. Si el clonado falla, no llega a crear sesion.

4. **El `connector_uuid` de Gmail puede quedar viejo, y eso rompe el unico
   canal de salida.** El 22/11/2026 las dos routines de noviembre apuntaban a
   `0d4a23f2-...`, que ya no figuraba entre los conectores de la cuenta; el
   vigente era `3203d055-...`. Una routine asi corre, mide bien y no puede
   mandar el mail. Al crear o revisar una, comparar el uuid que tiene contra el
   que lista la skill `schedule` ese dia.
5. **Un `update` de `job_config` lo reemplaza entero**, no hace merge: hay que
   reenviar `environment_id`, `session_context` y `events` completos o se
   pierde el prompt. `mcp_connections` si se puede actualizar solo, y
   `run_once_at` y el cron sobreviven.

El intervalo minimo de una routine recurrente es **1 hora**; `*/30` se rechaza.

Relacionado: [[project_seo_linea_base]], [[project_dmarc]], [[reference_github_repo]]
