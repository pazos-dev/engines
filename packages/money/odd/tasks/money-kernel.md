# Kernel Money — `@pazos-dev/money`

Documento de sesión de la tarea T1 del plan maestro `odd/tasks/erp-modular.md`: extraer el módulo
`Money` que ya está implementado en Contabilidad a un paquete kernel compartido y agregar la
aritmética decimal exacta general. Estado: T1.1–T1.5 implementado, verificado y mergeado a `main` vía PR #56 (merge commit `b8534fd`, 2026-12-17); ver evidencia en `## Log` L4–L11.

## Cómo retomar

- Tarea **T1** · Spec **S11** · Fase 1 · sin dependencias.
- Superficie de edición: `packages/money/**` y `pnpm-workspace.yaml` (agregar `packages/*`). No se toca
  Contabilidad acá: su adopción del kernel es T13
  (`engines/contability/odd/tasks/money-kernel-adoption.md`).
- Leer este documento completo hasta `## Log`. Si una tarea choca con una decisión, se pregunta; no se
  re-decide en silencio.
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm -r --filter @pazos-dev/money run build`, `typecheck`, `test`; desde la raíz
  `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S11** — Kernel Money con aritmética exacta y redondeo configurable:
  > "`@pazos-dev/money` debería contener únicamente conceptos monetarios fundamentales: `Money`,
  > `Currency`, operaciones aritméticas, precisión y estrategias de redondeo."
  > "Para cantidades fraccionarias, impuestos y cotizaciones también necesitarás aritmética decimal
  > exacta. Los importes finales pueden representarse mediante unidades monetarias menores con
  > `bigint`."
  > "La regla de redondeo de un documento fiscal deberá poder configurarse según sus requisitos;
  > compartir la aritmética no implica que todos los motores deban redondear en el mismo momento."
  > "Debe saber redondear, pero no decidir en qué momento una factura necesita redondearse."
  > "Debe saber repartir dinero, pero no decidir cómo distribuir los costos de una compra."
  > "Esas decisiones pertenecen a los motores que consumen la librería."

## Decisiones heredadas del plan maestro

- **D3** — Kernel `@pazos-dev/money` como paquete raíz `packages/money`, extraído del módulo
  `shared/money` ya implementado en Contabilidad más `Decimal` exacto general; Contabilidad lo adopta
  en T13. La política de redondeo (momento y modo) es configuración por tipo de comprobante en
  Billing; el kernel no impone una política global.
- **D16** — Superficies disjuntas: esta sesión solo edita `packages/money/**` y
  `pnpm-workspace.yaml`.
- **D17** — Gates y verificación; sin `number` para dinero en ningún camino.

## Revisión del Money existente en Contabilidad

El módulo vive en
`engines/contability/packages/core/src/core/domain/shared/money/` y está implementado y probado
(README propio, specs `docs/specs/money.md`, `rounding.md`, `currency-catalog.md`, tests M01–M15,
RD01–RD20, IC01–IC14 y regresiones). **Se reutiliza tal cual su semántica y sus vectores.**

| Archivo actual | Qué aporta | Decisión |
| --- | --- | --- |
| `currency.ts` | `Currency { code, scale }`; código `^[A-Z]{3}$`; escala entero 0..6; ISO con unidad menor decimal fija la escala oficial; ISO sin unidad menor se rechaza; código ausente del catálogo es moneda propia con escala declarada; `create`/`fromJSON`/`toJSON`/`equals`. | Extraer sin cambios. |
| `currency-catalog.ts` | Catálogo ISO 4217 generado (publicación, escalas, códigos sin unidad menor) y listas de consulta. | Extraer con su script generador. |
| `dto/currency-dto.ts`, `dto/money-dto.ts` | `CurrencyJSON { code, scale }`, `MoneyJSON { minorUnits: string, currency }`. | Extraer. |
| `rounding-mode.ts` | `RoundingMode` (`HALF_UP`, `HALF_EVEN`, `DOWN`) y `DEFAULT_ROUNDING_MODE = "HALF_UP"`. | Extraer. |
| `factor.ts` | `MoneyFactor` decimal exacto (numerador / potencia de diez), `fromDecimal`, `toDecimal` conserva el literal, tope de 12 decimales. | Su semántica pasa a `Decimal`; en T13 `MoneyFactor` queda como capa de compatibilidad. |
| `money.ts` | `Money { minorUnits: bigint, currency }`; `fromMinorUnits`, `fromDecimal` estricto, `fromJSON`/`toJSON`, `add`, `subtract`, `multiply(factor, mode?)`, `divide(bigint, mode?)`, `allocate`, `compare`, `equals`, `toDecimal`; redondeo simétrico por signo; reparto por mayor residuo con empate por orden de entrada. | Extraer; `multiply` acepta `Decimal`. |
| `exchange-rate.ts` | `ExchangeRate { from, to, factor }`; factor estrictamente positivo; rechaza misma moneda; sin fecha, fuente ni historial; `equals` por valor; `toJSON`. | Extraer sin cambios. |
| `money-errors.ts` | `MoneyError` con códigos estables (`INVALID_CURRENCY`, `INVALID_MONEY`, `CURRENCY_MISMATCH`, `INVALID_FACTOR`, `DIVISION_BY_ZERO`, `INVALID_ROUNDING_MODE`, `INVALID_EXCHANGE_RATE`). | Extraer; `Decimal` agrega `INVALID_DECIMAL`. |
| `scripts/sync-iso4217.mjs` | Regenera el catálogo desde la lista oficial (o `--input <xml>`), con validación de truncado y procedencia. | Mover al paquete nuevo y ajustar `OUTPUT`; exponer `pnpm sync:iso4217`. |
| `packages/core/tests/domain/shared/money/*` | Vectores de money, rounding, regresiones y catálogo; tests de `foreign-currency*`. | Portar/duplicar como tests del kernel; T13 valida que Contabilidad siga verde. |

### Qué falta agregar

1. **Paquete `packages/money`** con `package.json` publicable (`@pazos-dev/money`), ESM `NodeNext`,
   TypeScript estricto, `exports`, script de build/typecheck/test con la convención del repo, barril
   `index.ts` y `README.md`. Agregar `packages/*` a `pnpm-workspace.yaml`.
2. **`Decimal`**: aritmética decimal exacta general (hoy `MoneyFactor` solo parsea, expone
   numerador/denominador y `toDecimal`; no suma, resta, compara ni redondea). Representación
   `coeficiente bigint + escala` 0..12; `fromDecimal(text)` con el mismo patrón estricto, sin espacios,
   prefijos de signo, ceros a la izquierda, exponentes ni comas; `add`, `subtract`, `multiply`,
   `divide(escalaObjetivo, modo)`, `compare`, `equals` por valor, `negate`, `round(escala, modo)`,
   `toDecimal()` que conserva la escala del literal de origen; errores `INVALID_DECIMAL` y
   `DIVISION_BY_ZERO`; nunca `number`.
3. **Unificación de factor con decimal**: `Money.multiply` y `ExchangeRate` usan `Decimal` como tipo
   de factor y el kernel no exporta `MoneyFactor`. En T13, `MoneyFactor` de Contabilidad se conserva
   como adaptador/alias sobre `Decimal` (su código `INVALID_FACTOR` queda en el catálogo del kernel
   para T13). T1 no toca Contabilidad.
4. **Tests nuevos de Decimal** además de los vectores heredados: suma/resta con escalas distintas,
   multiplicación (tope de 12 decimales), división con cada modo, negativos, `bigint` grande, rechazo
   de floats y literales inválidos.

### Qué NO se agrega

Impuestos, políticas de redondeo por documento o por libro, formateo localizado, lookup o historial
de cotizaciones, cuentas, persistencia, puertos, repositorios o cualquier workflow de negocio. El
kernel sabe redondear (modo y operación) pero no decide en qué momento una factura necesita
redondearse; sabe repartir dinero por mayor residuo pero no decide cómo distribuir los costos de una
compra. El kernel es una librería pura sin dependencias runtime ni de Node/HTTP/base/framework.

## Diseño cerrado

- **`Currency`** — `{ code, scale }`; `code` `^[A-Z]{3}$`; `scale` entero 0..6; reglas del catálogo
  ISO tal como están implementadas y probadas; `create`, `fromJSON`, `toJSON`, `equals`.
- **`Decimal`** — `coeficiente bigint + escala` 0..12; `fromDecimal(text)`; `add`, `subtract`,
  `multiply`, `divide(targetScale, mode)`, `compare`, `equals` por valor, `negate`, `round(scale, mode)`,
  `toDecimal()`; `INVALID_DECIMAL` para literal inválido y `DIVISION_BY_ZERO` para divisor cero.
  Multiplicar conserva exactitud y permite redondear en la operación que corresponda.
- **`Money`** — `{ minorUnits: bigint, currency: Currency }`; la escala es siempre `currency.scale`
  (no se duplica campo). `fromMinorUnits`, `fromDecimal(text, currency)` (rechaza más decimales que la
  escala aunque sean ceros), `fromJSON`/`toJSON` (`minorUnits` como string entero canónico y
  `currency`), `add`, `subtract`, `multiply(Decimal, modo?)` (multiplica exacto y redondea una sola
  vez al final), `divide(bigint, modo?)` (divisor entero, nunca Money/Money), `allocate(partes |
  pesos)` (mayor residuo, empate por orden de entrada, suma exacta, acepta número de partes o lista
  de pesos `bigint` positivos), `compare`, `equals`, `toDecimal()`.
- **`RoundingMode`** — `HALF_UP | HALF_EVEN | DOWN`; `DEFAULT_ROUNDING_MODE = "HALF_UP"`. Redondeo
  simétrico por magnitud y signo preservado: `HALF_UP` en empate se aleja del cero; `HALF_EVEN` en
  empate solo si el cociente truncado es impar; `DOWN` trunca hacia cero. El modo es opcional en
  operaciones con fracción (default explícito) y nunca se deduce de la moneda. El kernel no decide el
  momento del redondeo de un documento fiscal.
- **`ExchangeRate`** — `{ from, to, factor: Decimal }` con factor estrictamente positivo y monedas
  distintas; sin fecha ni fuente ni historial. `convert(amount, mode?)` valida que el importe
  pertenezca a `from` (misma moneda y escala) y hace un único redondeo a la escala de `to`,
  devolviendo un `Money` nuevo en `to`; `Money.multiply` sigue manteniendo la moneda y la escala
  del receptor.
- **`MoneyError`** — códigos estables existentes; `Decimal` usa `INVALID_DECIMAL`. `MoneyFactor` y su
  código `INVALID_FACTOR` se conservan en T13.
- **Serialización** — JSON y texto son los únicos bordes; `minorUnits` como string entero canónico;
  nunca `number`.

## Tasks

- **T1.1** · S11 · worker · `feat(money): scaffold shared money kernel package` — `packages/money`
  (`package.json`, tsconfigs, script de tests, `RoundingMode`, barril, `README.md` esqueleto),
  `packages/*` en `pnpm-workspace.yaml`, `tests/public-api.test.mjs` · commit 18e0986.
- **T1.2** · S11 · worker · `feat(money): add currency and iso 4217 catalog` — `Currency`,
  `MoneyError` (códigos estables existentes) y `currency-catalog.ts` extraídos, script
  `sync:iso4217` reubicado, DTO `CurrencyJSON`, tests IC01–IC12 y validaciones de `Currency`
  (IC13–IC14 dependen de `Money` y se portan en T1.4) · commit b44f011.
- **T1.3** · S11 · worker · `feat(money): add exact decimal arithmetic` — `MoneyError` (con
  `INVALID_DECIMAL`), `Decimal` completo; tests de aritmética, redondeo, división, negativos,
  `bigint` grande, rechazo de floats y literales inválidos · commit e028063.
- **T1.4** · S11 · worker · `feat(money): add exact money, rounding and exchange rate` — `Money`
  con `multiply(Decimal, modo?)`, `ExchangeRate` con `factor: Decimal`, DTO `MoneyJSON`, barril
  final (sin `MoneyFactor` en el kernel); tests M01–M15, RD01–RD20, regresiones y reglas de
  ExchangeRate portadas · commit b82a0fc.
- **T1.5** · S11 · worker · `docs(money): document kernel api and extracted rules` — README con API,
  invariantes, procedencia de la extracción, script del catálogo y verificación final de gates ·
  commit 5d86d6a.

## Abiertos

- El tope de 12 decimales para `Decimal` se hereda de `MoneyFactor`; subirlo no cambia resultados,
  solo amplía lo aceptado.
- No hay decisiones de producto abiertas para T1. La cuestión `MoneyFactor` quedó resuelta en L3:
  `Decimal` primero (T1.3), `Money`/`ExchangeRate` con `Decimal` (T1.4) y el kernel no exporta
  `MoneyFactor`. La conversión propuesta en la revisión PR #56 quedó aprobada por el dueño e
  implementada como `ExchangeRate.convert(amount, mode?)` (ver L12).

## Log

- **L1** — Sesión habilitada por el dueño (verbatim):
  > "en t1 contability ya tiene un Money vamos a extraerlo y ver que podemos usar y anadir revisa
  > vamos acrear la carpeta de cada motor con los .md de cada plan por separado para abrir sesiones en
  > cada uno"

- **L2** — Pedido original, revisión y decisiones de arquitectura: ver `odd/tasks/erp-modular.md`
  (`## Log`, L1–L5). Esta sesión retoma T1 con la revisión del módulo existente en Contabilidad y la
  confirmación de que se extrae su semántica y sus vectores, agregando `Decimal`.

- **L3** — Revisión del plan y aprobación con ajustes (verbatim):
  > "Debe saber redondear, pero no decidir en qué momento una factura necesita redondearse.
  > Debe saber repartir dinero, pero no decidir cómo distribuir los costos de una compra.
  > Esas decisiones pertenecen a los motores que consumen la librería.
  > Mi conclusión
  > Yo aprobaría el plan con esos pequeños ajustes.
  > Estás construyendo un Shared Kernel monetario, no otro motor de negocio. Una librería pequeña,
  > independiente, determinista, sin base de datos y sin dependencias externas de ejecución
  > innecesarias.
  > Y lo mejor es que, cuando mejores o corrijas la lógica monetaria, podrás beneficiar a todos tus
  > motores desde una única implementación.
  > Mi evaluación se basa en el plan que me has compartido, no en una nueva revisión directa del
  > repositorio."

  Decisión adoptada: los dos límites de responsabilidad quedan en S11 y en «Qué NO se agrega»; el
  orden de tasks queda T1.3 `Decimal` y T1.4 `Money`/`ExchangeRate`, sin `MoneyFactor` en el kernel.

- **L4** — Ejecución de T1.1–T1.5 en la rama `feat/money-kernel` (base `main`): commits `18e0986`
  (T1.1), `b44f011` (T1.2), `e028063` (T1.3), `b82a0fc` (T1.4) y `5d86d6a` (T1.5).
  El paquete `packages/money` (`@pazos-dev/money`) exporta `RoundingMode`/`DEFAULT_ROUNDING_MODE`,
  `Currency` + catálogo ISO 4217, `MoneyError` + `INVALID_DECIMAL`, `Decimal` (coeficiente bigint
  + escala 0..12), `Money` con `multiply(Decimal, modo?)`, `ExchangeRate` con `factor: Decimal` y
  los DTOs; sin `MoneyFactor` en el kernel. `MoneyFactor` e `INVALID_FACTOR` quedan para el
  adaptador de Contabilidad en T13.
  - Verificación observada: `pnpm --filter @pazos-dev/money run build|typecheck|test` → 78 tests,
    78 pass, 0 fail (M01–M15, RD01–RD20, RB1–RB5, IC01–IC14 portados + D01–D10 de `Decimal`);
    `oxlint packages/money` y `prettier --check` del paquete limpios; desde la raíz `pnpm check`
    (todos los motores en verde, money 78/78), `pnpm lint` y `pnpm format:check` → exit 0.
  - Límites de slice: T1.1 (~503 líneas con el plan) y T1.2 (~1324 acumuladas) pasan ~400 líneas
    porque incluyen el catálogo ISO generado y los vectores de prueba portados verbatim; T1.3, T1.4
    y T1.5 son slices chicos. Forma de entrega: una rama/PR para `packages/money`; el catálogo
    generado y los tests portados dominan el diff.
  - Bookkeeping fuera de la superficie D16: `pnpm-lock.yaml` (importer de `packages/money`) y
    `odd/tasks/estado.md`. El cambio local previo en
    `engines/catalog/odd/tasks/plan-servicios-implementacion.md` quedó guardado en `git stash`
    (`wip catalog plan servicios (temporal por branch money)`) al crear esta rama desde `main`.

- **L5** — Revisión pragmatic-engineering y fachada `money` (pedido del dueño, 2026-12-17, rama
  `feat/money-kernel`, commit `refactor(money): apply pragmatic standard and add money facade`):
  `rounding-mode.ts` se fusionó en `rounding.ts`; `decimal-text.ts` centraliza el patrón, el split y
  el formateo decimal que comparten `Decimal` y `Money`; `Decimal` deduplica la alineación de escalas
  en un helper privado; `MoneyError` expone constructores con nombre estáticos (`invalidCurrency`,
  `invalidMoney`, `invalidDecimal`, `currencyMismatch`, `invalidFactor` para T13, `divisionByZero`,
  `invalidRoundingMode`, `invalidExchangeRate`); comentarios de `src/` y del generador
  `sync-iso4217.mjs` en español (plantilla y `currency-catalog.ts` alineados; no se regeneró contra
  la red, solo `node --check` del script); nueva fachada congelada `money` (`src/kernel.ts`) con toda
  la superficie de valores, exportada desde el barril y documentada en el README con su ejemplo de
  invocación. Verificación observada: `pnpm --filter @pazos-dev/money run build|typecheck|test` → 79
  tests, 79 pass, 0 fail; `oxlint packages/money` y `prettier --check` del paquete limpios; desde la
  raíz `pnpm check` (todos los motores, money 79/79), `pnpm lint` y `pnpm format:check` → exit 0.

- **L6** — Reorganización por carpetas con patrón rules/guards (pedido del dueño, 2026-12-17, rama
  `feat/money-kernel`): `src/` quedó dividido en `errors/`, `shared/`, `currency/`, `decimal/`,
  `money/` y `exchange-rate/`, cada uno con su barril `index.ts`; la validación se extrajo a clases
  de reglas estáticas (`CurrencyRules`, `DecimalRules`, `MoneyRules`, `ExchangeRateRules` y
  `RoundingRules`) con constructor privado que validan y lanzan `MoneyError`, y los guards de
  operando quedaron en su clase (`#compatibleMinorUnits` en `Money`, `requireDecimal` privado en
  `decimal.ts`) para evitar ciclos. El catálogo ISO 4217 se movió a
  `src/currency/currency-catalog.ts` y el script `sync:iso4217` apunta ahí. La superficie pública
  del barril raíz y las claves del objeto `money` no cambiaron; los mensajes de error son idénticos.
  Verificación observada: build, typecheck y test del paquete → 79 tests, 79 pass, 0 fail;
  `oxlint packages/money`, `prettier --check` del paquete y `node --check` del generador limpios;
  desde la raíz `pnpm check` (todos los motores, money 79/79), `pnpm lint` y `pnpm format:check`
  → exit 0.

- **L7** — Revisión PR #56, corrección 1: los constructores privados de TypeScript se borran en
  runtime, así que `Currency`, `Decimal`, `Money` y `ExchangeRate` reciben un token Symbol
  module-private en el constructor y lanzan su `MoneyError` de concepto (`INVALID_CURRENCY`,
  `INVALID_DECIMAL`, `INVALID_MONEY`, `INVALID_EXCHANGE_RATE`) si JavaScript los invoca con
  `new` directo, saltándose las fábricas. Pruebas de regresión `tests/runtime-constructors.test.mjs`
  (RC01–RC05, RED→GREEN); commit `883d0ab`.

- **L8** — Revisión PR #56, corrección 2: `Money.allocate()` limita a 10 000 partes o pesos
  (`MAX_ALLOCATION_PARTS` en `money/rules.ts`) y rechaza entradas mayores con `INVALID_MONEY`
  antes de reservar memoria, en lugar de un `RangeError` nativo; se conservan el algoritmo de mayor
  residuo y la suma exacta. Pruebas RD21–RD22 (límite exacto, suma exacta y entradas excesivas);
  README y JSDoc de `allocate` documentan el tope; commit `3e357c4`.

- **L9** — Revisión PR #56, corrección 3: el generador `sync-iso4217.mjs` emite comillas dobles,
  `.toSorted()` y acepta `--output <archivo.ts>`; regenerar con el XML de origen produce el archivo
  versionado byte a byte. Fixture offline `tests/fixtures/iso4217-list-one.xml` (SHA-256 verificada
  contra la procedencia del catálogo) y prueba `tests/catalog-regeneration.test.mjs` (RG01–RG02) sin
  red; commit `06f93b1`.

- **L10** — Revisión PR #56, corrección 4: se corrigió la documentación que sugería que
  `Money.multiply` convierte monedas; `ExchangeRate` valida y conserva la tasa pero no convierte
  importes y `Money.multiply` mantiene la moneda y escala del receptor. Se evaluó incorporar
  `convert()` y quedó como propuesta en `## Abiertos`, sin ampliar el contrato público. Verificación
  final: `pnpm check`, `pnpm lint`, `pnpm format:check` y `pnpm check:structure` verdes (88 tests
  en `@pazos-dev/money`); los cuatro commits de la revisión están en `feat/money-kernel` (PR #56).

- **L11** — Cierre (2026-12-17): PR #56 mergeada a `main` con merge commit `b8534fd`, CI `check` en
  verde y rama remota `feat/money-kernel` eliminada. T1.1–T1.5 quedan tachadas en
  `odd/tasks/estado.md`. Próximo paso del tablero: T13 (Contabilidad adopta el kernel) o T2 en
  paralelo; la propuesta de `convert()` sigue en `## Abiertos` a la espera de aprobación.

- **L12** — Conversión aprobada por el dueño («si haz el convert», 2026-12-17, rama
  `feat/money-convert`): se agregó `ExchangeRate.convert(amount: Money, mode?: RoundingMode): Money`
  con la regla `ExchangeRateRules.convertedMinorUnits`: valida `Money` (`INVALID_MONEY`), moneda y
  escala iguales a `from` (`CURRENCY_MISMATCH`) y calcula exacto con bigint
  `minorUnits × coefficient × 10^to.scale / 10^(from.scale + factor.scale)` con un único redondeo
  por `RoundingRules.quotient` a la escala de `to`. Pruebas nuevas en `tests/exchange-rate.test.mjs`
  (escalas distintas, redondeo único sin pre-redondeo en la escala de origen, modos, negativos y
  rechazos); README y tablero actualizados. Verificación observada:
  `pnpm --filter @pazos-dev/money run build|typecheck|test` → 91 tests, 91 pass, 0 fail;
  `oxlint packages/money`, `prettier --check` del paquete, `pnpm check:structure`, `pnpm lint` y
  `pnpm format:check` → exit 0. `pnpm check` local falló por timeouts ajenos en `engines/catalog`
  (test >5s) y `engines/inventory/packages/postgres` (cascada SIGTERM), con `packages/money` en
  91/91; la corrida completa queda para CI con su PostgreSQL de servicio.


