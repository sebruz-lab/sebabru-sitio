---
name: project_textos_web_desde_clases
description: De cada clase de un punto (Planetas 2025 y siguientes) salen el texto completo + textos web: función del punto y el punto en los 12 signos
metadata:
  type: project
---

Pedido de Seba el 2026-11-17, arrancando por Mercurio (clase Planetas 2025-09-11): por cada clase que aborda un punto (planeta, nodo, casas...) se hacen TRES cosas:

1. La desgrabación fiel y mejorada de la clase completa (criterios de [[reference_whisper_clases]]).
2. **Función del punto** (lo que desarrolla en la primera hora): no es un resumen, sino unas pocas ideas centrales armadas en un texto de extensión parecida a la de los textos del punto en cada signo (~200–350 palabras). Va como bajada o intro de `/carta-natal/<punto>/`, que hoy está vacía a propósito ([[project_paginas_textos]]).
3. **El punto en los 12 signos**, sacado de la clase. Los textos actuales viven en `carta_textos/<punto>-<signo>` (JSON en public/textos/signos). Hasta Leo, lo que hay es un dictado de Seba: se incorpora a lo que dice en clase o se reemplaza. Desde Virgo ya son desgrabaciones de clases de YouTube. Sagitario a Piscis están "en proceso" y se escriben desde cero con la clase.

**Why:** completar los signos que faltan en el sitio y que los textos web sean su voz de clase.

**Editor (desde 2026-11-17):** los textos se revisan en la "Mesa de textos", artifact https://claude.ai/artifact/FTH6dshKdFzsQXwySMUvvn (fuente local: editor-textos.html en la carpeta de la sesión). Base `textos/<punto>-<signo>` (y `<punto>-funcion` con `titulo`), campos texto, imagen, estado (revisar | listo | subido), origen, actualizado. Cada punto nuevo se carga ahí con ArtifactData batch (estado "revisar"). Para subir: leer los docs con estado "listo", armar el JSON de textos-puntos.js, correr paginas-textos.js, commit + push, y después marcar esos docs como "subido".

**How to apply:** el permiso para escribir rige solo para este pedido ([[feedback_nunca_rellenar_texto]]): todo sale de lo que Seba dice en clase, nada inventado. Mantener los campos `imagen` existentes tal cual. Entregar borradores en C:\dev\whisper-clases\salida\<curso>\; no escribir en Firestore: Seba revisa y se cargan con textos-puntos.js y paginas-textos.js.
