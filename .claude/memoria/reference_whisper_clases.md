---
name: reference_whisper_clases
description: "Transcripción local de clases con Whisper large-v3 en C:\\dev\\whisper-clases: reemplaza a los subtítulos automáticos como fuente de las desgrabaciones para el libro y /signos/"
metadata:
  type: reference
---

Desde el 2026-11-15 las clases se transcriben con `C:\dev\whisper-clases\transcribir.bat "<video o audio>"`
(faster-whisper, large-v3, GPU RTX 3050 6 GB, int8_float16). Sale `salida\<nombre>.txt` (texto corrido, párrafos
por pausas de 2 s) y `.srt`. Una hora de clase tarda ~8 min. Sirve el mp4 de `D:\Videos Clases` o el `.m4a` de
`D:\Videos Clases\Zoom\<fecha> <aula>\` (al ser "audioNNN.m4a", la salida toma el nombre de la carpeta).

**Why:** los subtítulos automáticos eran el cuello de botella de calidad del proceso SRT → libro (skill
`corrector-seba`, `libro-desgrabaciones.md`): pasajes irreconocibles y nombres mal transcriptos.

**How to apply / trampas:**
- **No usar `hotwords`**: en la primera prueba reemplazó 34 s de habla real por la lista del glosario. El glosario
  (`glosario.txt`) va como `initial_prompt` en forma de frase, y un detector marca `[?]` cualquier seguidilla de 3+
  términos del glosario e imprime el minuto.
- PyAV tiene que quedar `<16` (la 19 rompe faster-whisper 1.2.1 con `metadata_errors`).
- Las DLL de CUDA vienen de los paquetes `nvidia-cublas-cu12`/`nvidia-cudnn-cu12` del venv; el script las registra.
- Glosario y correcciones: ver [[feedback_mejorar_glosario]]. Pendiente: limpiador del `.txt` para la etapa de edición (ver [[feedback-no-tocar-texto]],
  [[project-ebook-identidad]], [[project_paginas_textos]]).
