---
name: feedback-facturacion-rutina
description: Reglas fijas para facturar cuando Seba pasa un listado de montos; no volver a preguntarlas
metadata:
  node_type: memory
  type: feedback
  originSessionId: 7e6362a3-b0e1-4c13-9284-3e23c56c282b
  modified: 2026-12-16T00:00:00.000Z
---

Cada pocos días Seba pasa un listado de montos de ingresos y pide facturarlos. Las reglas están
fijadas y no hay que volver a preguntarlas.

**El renglón dice una de tres palabras y nada más** (decisión del 2026-11-26): `Clases`,
`Sesiones` o `Consultas`. `factura.renglon()` rechaza cualquier otra cosa.

| Qué | Renglón y código |
|---|---|
| Todo lo de la escuela: cuotas, cursos grabados, libro | **03 Clases** |
| Atender a alguien, menos de $100.000 | **02 Sesiones** |
| Atender a alguien, $100.000 o más | **01 Consultas** |

El corte está en `TOPE_SESION` (`factura.js`). Antes del 2026-11-26 eran $80.000, y hasta el
15/11 los de hasta $55.000 alternaban sesiones y clases: las dos reglas están muertas, no
reponerlas.

- Siempre **fecha de hoy**, una unidad por factura, **consumidor final sin identificar** (el tope
  para pedir DNI son $10.000.000, así que nunca hace falta).
- Si los servicios fueron de otros días, se declara el **período de servicio**
  (`fchServDesde` / `fchServHasta`) y el PDF imprime "Período facturado".
- Tope autoimpuesto de **$1.000.000** por comprobante: un ingreso mayor se parte en varias
  facturas parejas del mismo día.

**Dos cosas que se aprendieron el 2026-12-10 y se vuelven a cruzar:**

- **AFIP no acepta una fecha anterior a la del último comprobante emitido** (error **10016**). El
  margen de 10 días para servicios es sólo una de las dos condiciones; la otra es el orden. Así
  que si en una jornada hay montos de días distintos, **se emiten de la fecha más vieja a la más
  nueva**, y una vez que salió algo con la fecha de hoy ya no se puede volver atrás: lo que queda
  es fecha de hoy con el período declarado. Una cuota del 09/12 se rechazó aunque entraba
  holgada en el margen, porque la factura anterior era del 10/12. La numeración no se gasta: AFIP
  no numera lo que rechaza.
- **Si un monto de la lista es en realidad una cuota del padrón o un ingreso de Finanzas, emitirlo
  por su id** (`pagoRef` / `ingresoId`) y no como monto suelto. Así queda atado, sale con el
  renglón correcto y no se puede facturar dos veces. La 00003-00000025 salió como monto suelto y
  como "Consultas" siendo la cuota de una formación, y hubo que reconciliarla a mano después.

**El tope del periodo (desde el 15/12/2026):** Seba avisó que **si factura más de $400.000 en lo
que queda de 2026 se pasa de categoría en el monotributo**. El facturador ahora lo controla solo:
el margen vive en `topePeriodo` de `C:\dev\afip\config.json`, la pantalla muestra cuánto queda y
una emisión que lo cruce se corta con el número exacto (`pasarTope: true` la emite igual).

- **Antes de armar una tanda, mirar el margen y decirlo junto a la lista.** Si la tanda lo cruza,
  decir con cuál se cruza y cuánto sobra, y esperar el OK: nunca emitir hasta el límite y frenar
  a mitad de camino.
- **Desde enero de 2027 el tope se elimina** (Seba, 15/12/2026), y el control se apaga solo cuando
  vence el período: no hay que acordarse de sacarlo.
- **A mitad de 2027 se vuelve a mirar** (Seba, 16/12/2026), y lo mas probable es que para entonces
  tenga que **recategorizarse**. Si de ahi sale un techo nuevo, es cargar otro `topePeriodo` con su
  rango y su margen: no hay nada que programar.
- **No es la cuenta fiscal.** El tope del monotributo va por ingresos brutos y 12 meses móviles;
  esto suma sólo lo que emite la herramienta en un rango. Un cobro sin facturar (Wise, PayPal,
  efectivo) no aparece y probablemente sí cuente para la recategorización.

**Why:** son muchas facturas seguidas y preguntar las mismas reglas cada vez hace lento algo que
Seba quiere resolver en un mensaje.

**How to apply:** armar la tanda con [[project-facturador-afip]] y **mostrarle la lista completa
antes de emitir** (monto, renglón, cuáles se parten, total). Recién con su OK pedir los CAE: una
factura emitida no se borra, sólo se anula con nota de crédito. Antes de emitir, cruzar los montos
contra `pagosSinFacturar()` e `ingresosSinFacturar()`, para no facturar dos veces la misma plata.
