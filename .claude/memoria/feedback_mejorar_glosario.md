---
name: feedback_mejorar_glosario
description: "Regla de Seba: cada vez que se transcribe algo con Whisper, o él corrige una transcripción, mejorar glosario.txt y correcciones.txt"
metadata:
  type: feedback
---

Pedido de Seba el 2026-11-16: **siempre que transcribas, mejorá el glosario.** Sin que lo pida, en cada transcripción
con Whisper ([[reference_whisper_clases]]) y cada vez que él corrige un texto que salió de una.

**Why:** los errores de Whisper se repiten (nombres, "Scorpio", "Brupp"). Cada uno que se anota deja de costar una
vuelta de corrección la semana siguiente.

**How to apply:** son dos archivos distintos en `C:\dev\whisper-clases\`, no mezclarlos:
- `correcciones.txt` (`error => correcto`): se aplica solo al terminar de transcribir. Va acá todo error que sea
  **siempre** un error. Lo que podría estar bien en otro contexto no va: se le pregunta a Seba. Para reaplicarlo a una
  transcripción vieja: `transcribir.bat salida\X.txt salida\X.srt` (con .txt/.srt no corre Whisper).
- `glosario.txt`: el contexto que recibe Whisper. Límite duro de ~220 tokens (164 usados al 2026-11-16, 32
  términos); el script corta desde abajo y avisa "quedan afuera". Solo nombres o términos raros que Whisper no conoce,
  ordenados por importancia. Lo común (Sol, Leo, Marte) no va. Si se llena, sacar lo que nunca falló.
- Al terminar cada transcripción, mirar el `.txt` buscando nombres y términos mal escritos, sumar los seguros a
  `correcciones.txt`, reaplicar, y decirle a Seba en una línea qué se sumó.
- `vocabulario.py` saca nombres propios de los textos del sitio; se puede volver a correr cuando haya textos nuevos.
