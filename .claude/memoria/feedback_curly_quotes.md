---
name: feedback-curly-quotes
description: "The Edit tool can introduce curly/typographic quotes in HTML attributes, breaking CSS class application"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: e59449f6-991e-44dc-97c1-a1ab5e9e0a99
  modified: 2026-09-16T13:14:38.669Z
---

After editing HTML files, the Edit tool can introduce Unicode curly quotes (`"` U+201D / `"` U+201C) instead of ASCII straight quotes (`"` 0x22) in class= and style= attributes.

**Why:** HTML parsers only recognize `"` (0x22) and `'` (0x27) as attribute delimiters. Curly quotes are treated as literal characters, so `class="layout-wrapper"` with curly quotes makes the browser interpret the class value as `"layout-wrapper"` (with the quote char included), breaking CSS entirely.

**How to apply:**
- **Do NOT proactively run the curly-quote check after every HTML edit.** The user explicitly asked (2026-09-16) to stop doing this routinely — it was becoming noise on every single command.
- Only check for curly quotes when there's an actual reported failure: CSS classes not applying, layout broken, flex not working, no max-width, etc. At that point, treat it as the first thing to rule out.
- Diagnose with PowerShell: `$bytes = [System.IO.File]::ReadAllBytes($filePath); $text = [System.Text.Encoding]::UTF8.GetString($bytes); $text.ToCharArray() | Where-Object { $_ -eq [char]0x201D }` — should return 0 matches
- Fix with: `$fixed = $content.Replace([char]0x201C, '"').Replace([char]0x201D, '"'); [System.IO.File]::WriteAllText($filePath, $fixed, (New-Object System.Text.UTF8Encoding $false))`
- Verify: `class=` should be followed by `22` (hex), not `e2 80 9d` (right curly quote UTF-8)
