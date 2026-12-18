# Contabilidad adopta el kernel Money

Documento de sesión de la tarea T13 del plan maestro `odd/tasks/erp-modular.md`: que
`@pazos-dev/contability-core` deje de duplicar la aritmética monetaria y pase a depender de
`@pazos-dev/money`, manteniendo intactos su API pública, su semántica y sus códigos de error
estables. Estado: plan escrito, sin código; depende de que T1 (`packages/money/odd/tasks/money-kernel.md`) exista.

## Cómo retomar

- Tarea **T13** · Spec **S11** · Fase 1 (después de T1) · depende de T1.
- Superficie de edición: `engines/contability/**` (y `pnpm-workspace.yaml` solo si hace falta para
  resolver `workspace:*`; coordinar con T1).
- Leer este documento completo hasta `## Log`. No se cambia el contrato de `Accounting` ni el
  adaptador Postgres ni el schema del ledger.
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm -r --filter "@pazos-dev/contability-*" run build`, `typecheck`, `test`, más
  `pnpm check`, `pnpm lint`, `pnpm format:check` desde la raíz.

## Specs

- **S11** — Kernel Money con aritmética exacta y redondeo configurable:
  > "`@pazos-dev/money` debería contener únicamente conceptos monetarios fundamentales: `Money`,
  > `Currency`, operaciones aritméticas, precisión y estrategias de redondeo."
  > "Para cantidades fraccionarias, impuestos y cotizaciones también necesitarás aritmética decimal
  > exacta. Los importes finales pueden representarse mediante unidades monetarias menores con
  > `bigint`."
  > "La regla de redondeo de un documento fiscal deberá poder configurarse según sus requisitos;
  > compartir la aritmética no implica que todos los motores deban redondear en el mismo momento."

## Decisiones heredadas del plan maestro

- **D3** — Kernel `@pazos-dev/money` en `packages/money`, extraído de `shared/money` de Contabilidad
  más `Decimal` exacto general; Contabilidad lo adopta en esta tarea T13.
- **D16** — Superficie exclusiva `engines/contability/**`.
- **D17** — Gates completos.

## Alcance

1. **Dependencia**: agregar `@pazos-dev/money: "workspace:*"` a
   `engines/contability/packages/core/package.json` (y al tsconfig/build si el repo lo requiere).
2. **Reemplazar la copia local**: `engines/contability/packages/core/src/core/domain/shared/money/`
   deja de ser la implementación; sus archivos públicos pasan a ser re-exports o adaptadores finos
   sobre `@pazos-dev/money`.
3. **Compatibilidad de API y códigos**:
   - Se conservan los símbolos públicos que exporta Contabilidad: `Currency`, `ExchangeRate`,
     `Money`, `MoneyFactor`, `RoundingMode`, `DEFAULT_ROUNDING_MODE`, `MoneyError`,
     `MoneyErrorCode`, DTOs `CurrencyJSON`/`MoneyJSON` y catálogo (`ISO_4217_PUBLISHED`,
     `listIsoCurrencies`, `listIsoCurrenciesWithoutMinorUnit`, `IsoCurrencyEntry`).
   - Se conservan los códigos de error estables: `INVALID_CURRENCY`, `INVALID_MONEY`,
     `CURRENCY_MISMATCH`, `INVALID_FACTOR`, `DIVISION_BY_ZERO`, `INVALID_ROUNDING_MODE`,
     `INVALID_EXCHANGE_RATE`. Si el kernel separa `Decimal` con `INVALID_DECIMAL`, la capa local de
     `MoneyFactor` mantiene `INVALID_FACTOR` para no romper tests ni consumidores.
   - Si el kernel no expone un alias `MoneyFactor`, se conserva acá como adaptador sobre `Decimal`
     con `fromDecimal`, `numerator`, `denominator` y `toDecimal` (misma semántica y tope de 12
     decimales).
4. **Sin tocar semántica ni vectores**: los tests existentes
   (`packages/core/tests/domain/shared/money/money.test.mjs`, `rounding.test.mjs`,
   `rounding-regression.test.mjs`, `currency-catalog.test.mjs`, `foreign-currency*.test.mjs`) deben
   seguir verdes sin cambiar expectativas. Se agregan tests que prueben que los símbolos de
   Contabilidad son los del kernel y que no queda copia duplicada (p. ej. `Money === KernelMoney` o
   comportamiento equivalente según cómo se re-exporte).
5. **Limpiar duplicación**: eliminar los archivos del antiguo `money/` que queden sin uso (o
   reducirlos a re-exports/adaptadores justificados), sin dejar el script `sync-iso4217` duplicado en
   Contabilidad si el generador vive en el kernel.

## Fuera de alcance

Cambiar el contrato de entrada/salida de la fachada `Accounting`; migrar el ledger o datos; tocar
`engines/contability/packages/adapter-postgres` y su schema; sustituir `MoneyFactor` por `Decimal` en
los DTOs públicos; modificar documentos/specs del motor más allá de anotar la procedencia del kernel.

## Verificación

- `pnpm -r --filter "@pazos-dev/contability-*" run build`, `typecheck`, `test` (la suite existente es
  el oráculo de paridad).
- `pnpm check`, `pnpm lint`, `pnpm format:check` desde la raíz.
- Revisar que `engines/contability/packages/core/package.json` declare `@pazos-dev/money` y que
  `pnpm-lock.yaml` se actualice con el workspace.
- Sin archivos del antiguo `money/` duplicados.

## Tasks

- **T13.1** · S11 · worker · `refactor(contability): use the shared money kernel` — dependencia
  `@pazos-dev/money`, re-exports/adaptadores en `core/domain/shared/money/`, `MoneyFactor` con
  `INVALID_FACTOR`, eliminación de la copia duplicada, tests de paridad y gates completos.

## Abiertos (cerrar antes de T13.1)

- Cerrado: T1 exporta `Decimal` (sin alias `MoneyFactor`); `MoneyFactor` queda como adaptador local
  sobre `Decimal` con `numerator`/`denominator`/`toDecimal` y `INVALID_FACTOR` (tope de 12 decimales).
- Cerrado: el `Money` del kernel conserva los nombres públicos (`fromMinorUnits`, `fromDecimal`,
  `fromJSON`, `minorUnits`, `currency`, `add`, `subtract`, `multiply`, `divide`, `allocate`, `compare`,
  `equals`, `toDecimal`, `toJSON`), pero `multiply` recibe `Decimal` y `ExchangeRate.factor` devuelve
  `Decimal`; el re-export directo rompería a los llamadores que pasan `MoneyFactor`, así que `Money` y
  `ExchangeRate` quedan como adaptadores finos sobre el kernel y el resto se re-exporta directo.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno; en T1 se extrae el Money ya existente en Contabilidad
  y se revisa qué usar y agregar. Pedido original, revisión y decisiones de arquitectura en
  `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T13.
- **L2** — T13.1 arrancada (2026-12-17): abiertos cerrados contra `packages/money` (T1): el kernel
  exporta `Decimal`, no `MoneyFactor`; `Money` y `ExchangeRate` del kernel usan `Decimal` como factor,
  así que se conservan adaptadores finos locales sobre el kernel con la API y los códigos estables de
  Contabilidad (`INVALID_FACTOR` vía `MoneyFactor`) y se re-exporta directo el resto (`Currency`,
  `MoneyError`, `RoundingMode`, catálogo ISO 4217 y DTOs).
- **L3** — Revisión del dueño de la PR #73 (2026-12-18), tres ajustes pedidos: P1 restaurar el contrato
  de siete códigos de `MoneyErrorCode` (sin `INVALID_DECIMAL`, que el kernel reserva para `Decimal` y
  `MoneyFactor` traduce a `INVALID_FACTOR`); P2 restaurar la invariante de suma en `allocate` y dejar
  anotado que unificar el reparto en el kernel exige tocar `packages/money`, fuera de la superficie de
  T13 (no bloqueante); P3 el script `sync:iso4217` de `engines/contability/package.json` apunta al
  kernel (`--filter @pazos-dev/money`).
