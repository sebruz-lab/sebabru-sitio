---
name: reference_skills_seo_evaluadas
description: Los tres paquetes de skills de SEO que se evaluaron el 20/11/2026 y por que solo sirve uno
metadata:
  node_type: memory
  type: reference
  originSessionId: bfabf832-793a-4baf-8109-237bfa4f1bbb
  modified: 2026-11-20T21:24:27.288Z
---

Seba paso tres paquetes de skills de SEO el 20/11/2026. **Solo uno sirve, y no
hay que instalarlo: alcanza con leerlo.**

| Paquete | Veredicto |
|---|---|
| `seranking/seo-skills` (32 skills) | **No.** Son la interfaz de uso del MCP de SE Ranking: producto de pago, OAuth con cuenta, consume creditos, prueba de 14 dias. Sin esa cuenta no tienen de donde leer. Y apuntan a una agencia que vende SEO a clientes (`client-onboarding-proposal`, `seo-agency-landing-page`, `seo-backlink-gap`), no al sitio de un astrologo. Seis piden ademas el MCP de Planable |
| `inhouseseo/superseo-skills` (11 skills) | **No.** Apache-2.0 y sin API keys, pero la mitad son de **escribir contenido** (`write-content`, `improve-content`, `content-brief`), que viola [[feedback_nunca_rellenar_texto]]. No tiene nada de SEO tecnico: el crawler esta en su plataforma paga. El README dice sin disimulo que las skills gratis no pueden leer datos historicos de Search Console |
| `coreyhaines31/marketingskills` -> **`seo-audit`** | **Si, como documento.** Markdown puro, ~3.000 palabras, sin API keys ni MCP ni cuenta |

**`seo-audit` no se instalo como skill**: el clasificador de auto mode bloquea
`npx skills add` (instalar una skill modifica las instrucciones de Claude). Se
bajo como referencia con `curl` a `C:\dev\scratch\seo-audit-ref`
(`SKILL.md` + 5 `references/*.md`), desde
`raw.githubusercontent.com/coreyhaines31/marketingskills/main/skills/seo-audit/`.
**Para una auditoria da lo mismo leerlo que tenerlo instalado**, y se evita
arrastrar las otras 52 skills del paquete.

Lo que aporta de verdad: umbrales (title 50-60, description 150-160, LCP <2,5 s,
INP <200 ms, CLS <0,1), orden de prioridad (crawlability -> tecnico -> on-page
-> contenido -> autoridad), formato de hallazgo con **evidencia obligatoria**, y
dos advertencias utiles: que `curl` y `WebFetch` no ven el JSON-LD inyectado por
JS, y que las ganancias rapidas estan en posicion 8-20 (este sitio tiene sus
consultas tematicas en 24-80, asi que esa palanca todavia no aplica).

Nombra Ahrefs, Semrush, Sitebulb, ContentKing y **Magister**, que es del propio
mantenedor y el archivo lo declara. Todas opcionales; no se uso ninguna.

**Lo importante, y vale para la proxima vez que aparezca una herramienta de
SEO:** ninguna skill mueve la aguja de este sitio. El diagnostico ya esta
medido en `PLAN-SEO.md`, que esta al dia y es mas fino que cualquier auditoria
desde cero. **Leer `PLAN-SEO.md` antes de proponer cualquier cosa de SEO acá.**
La auditoria del 20/11 esta en su seccion 11; el Kit, en la 12.

Relacionado: [[project_seo_linea_base]], [[feedback_nunca_rellenar_texto]],
[[project_textos_web_desde_clases]].
