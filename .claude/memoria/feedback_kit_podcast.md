---
name: feedback_kit_podcast
description: "Textos semanales del podcast Kit Astrológico (pie YouTube/Spotify, WhatsApp, mailing en Brevo): cómo se hacen en Claude Code y qué corrigió Seba"
metadata:
  type: feedback
---

Desde el 2026-11-16 (Kit 69) los textos del podcast se hacen en Claude Code con la skill `kit-podcast` (~/.claude/skills/kit-podcast/SKILL.md), que tiene su
consigna completa (pie de YouTube/Spotify primero, después WhatsApp, después mailing; uno por vez esperando su OK;
todo en bloque de código; inclusivo con x; no inventar tránsitos).

**Flujo que funcionó:**
1. Video crudo del episodio (`G:\Mi unidad\Seba Bru\Kit\Crudos\IMG_XXXX.MOV`) → [[reference_whisper_clases]].
   No hay SRT de por medio. El número de kit sale del audio, no del nombre del archivo.
2. Verificar sus tránsitos con `node C:\dev\efemerides\transitos.js <desde> <hasta>` (astronomy-engine, hora
   argentina, nodo verdadero). Él los pasa con glifos: `17/11 Sol ♏ cuadratura Nodo Norte ♒`. Usar su lista tal cual.
3. Mailing: `brevo-campania.js --plantilla kit` (botón "Escuchar el episodio", firma "Nos vemos la semana que
   viene"), `--listas suscriptores`, cuerpo en `borradores/AAAA-MM-kit-NN.md`, botón al show de Spotify si no hay
   link del episodio. Queda como borrador + prueba a info@; el envío lo aprieta Seba.

**Correcciones de Seba al Kit 69 (aplicarlas de entrada):**
- Arrancar con "Esta semana…", no con "Este es el Kit astrológico… número N".
- No repetir una palabra fuerte en el mismo párrafo (había tres "sobrevivir").
- Incluir el tono de alegría/reencuentro del episodio, no solo la parte difícil.
- Los links que nombra en el audio ("acá abajo les dejo") van en un bloque "Links que menciono en el episodio",
  antes de la invitación a comentar. Ebook → https://sebabru.com/ebook/ (la de descarga, suma a la lista).

**Why:** es trabajo semanal; cada corrección que no se recuerda vuelve a costarle una vuelta.
