# Valuation — motor de valoración y costos

Documento de sesión de la tarea T7 del plan maestro `odd/tasks/erp-modular.md`: motor de valoración de
inventario y costo de ventas en `engines/valuation` con `@pazos-dev/valuation-core` y
`@pazos-dev/valuation-postgres`. Estado: T7.1–T7.5 hechas en PRs apiladas pendientes de revisión/merge;
T7.6 (integración de salidas) implementada (2026-12-30).

## Cómo retomar

- Tarea **T7** · Spec **S7** · Fase 4 · depende de T1 (Money), T5 (costo de compra de Billing) y T6
  (movimientos de Inventory).
- Superficie de edición: `engines/valuation/**`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro; cantidades,
  costos y documentos se referencian por ids opacos que entrega el host (D1).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S7** — Costo de compra separado de la valoración del inventario:
  > "Separaría el costo de compra de la valoración del inventario"
  > "No modificaría Inventory para convertirlo en un motor financiero. Mantendría la valoración
  > separada, aunque inicialmente podría vivir como un módulo de contabilidad."
  > "Esa responsabilidad pertenece a un módulo de valoración (`Valuation` o `Costing`) que puede
  > implementar FIFO, promedio ponderado y otros métodos."

## Decisiones heredadas del plan maestro

- **D1** — Monolito modular; ids opacos y snapshots, sin imports entre motores.
- **D3** — `@pazos-dev/money` para importes, factores y redondeo; `Decimal` para costo unitario con
  más decimales que los importes monetarios.
- **D9** — Billing captura el costo de compra y sus componentes (flete, seguros, impuestos no
  recuperables, percepciones); Valuation es dueño de la valoración de existencias, el costo de ventas
  y los métodos (FIFO, promedio ponderado). Inventario sigue sin dinero.
- **D13** — El costo de ventas se expone a Contabilidad/host para el asiento correspondiente; no se
  guarda un saldo duplicado.
- **D16** — Superficie exclusiva `engines/valuation/**`.
- **D17** — Migraciones versionadas y tests de concurrencia/idempotencia.

## Modelo y contrato

- **Configuración de método** — por empresa (y opcionalmente por depósito; ver `## Abiertos`):
  promedio ponderado o FIFO. El método se fija en configuración; cambiarlo no reescribe capas ya
  cerradas sin registro.
- **Entradas de costo** — desde Billing (comprobante de compra y componentes de costo, moneda y
  cotización por ids opacos); desde Inventory, movimientos de cantidad (ingresos, salidas) por
  referencia opaca. Las entradas se registran idempotentemente por documento/movimiento de origen.
- **Capas y estado** — promedio ponderado: estado de cantidad y costo por empresa/depósito/artículo
  o unidad; FIFO: capas de costo por entrada con cantidad y costo unitario. `CostLayer`/estado
  reconstruible desde los eventos.
- **`CostOfSaleRecord`** — costo de ventas por salida (movimiento/documento de origen), consultable
  por período y empresa.
- **`CostAdjustment`** — corrección de costo como evento append-only con motivo y fecha; nunca una
  edición de un costo ya registrado.
- **Consultas** — costo unitario vigente, valor de existencias actual, costo de ventas por período,
  historial de capas/ajustes. `Money` para totales; `Decimal` para costo unitario y cantidades.
- **Puertos** — repositorio de eventos/capas/configuración; la integración con Billing/Inventory la
  coordina el host (no hay llamadas a otros motores). El costo de ventas se expone como dato para que
  el host pida el asiento a Contabilidad.

## Invariantes

- Valor de existencias y costo de ventas derivados de las capas/estado reconstruible; la suma de
  costos asignados no se inventa ni se pierde en redondeos (`Decimal` con precisión suficiente y
  redondeo explícito en los totales).
- Idempotencia por documento/movimiento de origen; reintentar un ingreso o una salida no duplica capa
  ni costo de ventas.
- Correcciones por evento nuevo; sin actualizar retroactivamente un período cerrado sin registro
  explícito.
- Sin cantidades físicas propias (las manda Inventory); sin precios de venta/compra (los manda
  Billing); sin asientos (los hace Contabilidad).

## Fuera de alcance

Cantidades físicas y movimientos (Inventory); precios de venta, compras, facturación (Billing);
asientos contables (Contabilidad); márgenes e informes (host/Reporting); impuestos; múltiples monedas
sin decisión; stock físico.

## Adaptador Postgres

- Schema `valuation`, migraciones `up`/`down`; tablas de eventos/capas/configuración con
  `company_id` y RLS `ENABLE` + `FORCE` + `USING`/`WITH CHECK` (D2).
- Índices por empresa/unidad/tiempo; claves de idempotencia; tests de concurrencia (dos ingresos
  simultáneos, salida contra última capa), paridad memoria/Postgres y aislamiento.

## Tasks

- **T7.1** · S7 · worker · `feat(valuation): scaffold valuation engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- **T7.2** · S7 · worker · `feat(valuation): add average and fifo costing domain` — configuración de
  método, capas FIFO, promedio ponderado, cálculo de costo de venta, ajustes append-only y errores;
  tests con el ejemplo 10×100 + 10×150 = 20 a 125 y costo de venta/margen.
- **T7.3** · S7 · worker · `feat(valuation): add costing commands, queries and memory adapter` —
  registro idempotente de ingresos/salidas desde referencias opacas, ajustes, consultas de costo
  unitario/valor/costo de ventas; tests de contrato.
- **T7.4** · S7 · worker · `feat(valuation): persist valuation in postgres with rls` — schema,
  migraciones, RLS, idempotencia y tests de concurrencia/paridad/aislamiento.
- **T7.5** · S7 · worker · `docs(valuation): document methods, events and contracts` — README con
  modelo, puertos, errores y contrato con Billing/Inventory/host; verificación final de gates.
- **T7.6** · S7 · worker · `feat(valuation): add outflow, transfer and return cost operations` —
  contrato de integración de salidas no-venta: comandos `recordLoss`, `recordServiceConsumption`,
  `recordPurchaseReturn`, `recordTransfer`, `recordCustomerReturn`; registros `CostOutflowRecord`
  (purpose `loss` | `service-consumption` | `purchase-return`) y `CostTransferRecord`; eventos
  outbox v1 por propósito; consultas `costOutflows` y `costTransfers`; migración Postgres `0004` y
  tests de contrato/paridad/concurrencia/RLS.

## T7.6 · Integración de salidas (contrato host ↔ Valuation)

- El host traduce `Inventory movement.reason + kind` y documentos de Billing a una intención de costo
  cerrada; Valuation no interpreta texto libre ni importa otros motores. Mapeo sugerido: `sale` →
  `recordIssue` (COGS); `repair` (consumo de repuesto) → `recordServiceConsumption`; `writeOff` o
  faltante de conteo → `recordLoss`; `return` a proveedor → `recordPurchaseReturn`; `return` de
  cliente o sobrante de conteo → `recordCustomerReturn`; traslado origen→destino → `recordTransfer`.
- Comandos nuevos en `CostingCommands`: `recordLoss`, `recordServiceConsumption`,
  `recordPurchaseReturn` (con `targetEntryId` opcional), `recordTransfer` (origen→destino en una
  sola UoW) y `recordCustomerReturn`. `recordIssue` se mantiene como venta/COGS (DV5) sin cambios.
- Registros: `CostOutflowRecord` inmutable con `purpose` (`loss` | `service-consumption` |
  `purchase-return`), artículo, depósito, `SourceReference`, cantidad, costo `Money`, método,
  consumos de capas FIFO, `targetEntryId` opcional y fechas; `CostTransferRecord` con origen,
  destino, cantidad, costo, métodos de ambos lados y consumos de origen. `recordCustomerReturn`
  crea un `CostEntry` (entrada) con costo explícito/convertido por `ExchangeRate`.
- Transferencia: preserva la suma exacta de costo entre métodos distintos con bloques
  cantidad+`Money` (sin redondeos); destino promedio suma cantidad y costo; destino FIFO crea capas
  con esos bloques; no genera COGS; toma locks de ambos pares en orden determinista.
- Devolución a proveedor: con `targetEntryId` consume de la capa/entrada original si hay remanente
  suficiente (error propio si no); sin target usa el método vigente y conserva la referencia de
  compra para trazabilidad. No es COGS.
- Idempotencia durable por `SourceReference` (mismo patrón que entradas/salidas) más clave
  idempotente opcional: replay `alreadyRecorded`, conflicto de payload `SourceReferenceConflictError`.
- Outbox v1 por propósito en la misma UoW: `valuation.cost-loss-recorded`,
  `valuation.cost-service-consumption-recorded`, `valuation.purchase-return-cost-recorded`,
  `valuation.cost-transferred-recorded`, `valuation.customer-return-cost-recorded`.
- Consultas: `costOutflows` (filtro por `purpose`, artículo, depósito y período; totales por moneda
  funcional) y `costTransfers` (filtro por artículo, depósitos y período); `costOfSales` sigue
  devolviendo solo ventas.
- Persistencia Postgres: migración `0004_outflows_transfers` con tablas `cost_outflow_records`,
  `cost_outflow_consumptions`, `cost_transfer_records` y `cost_transfer_consumptions` (o
  equivalente), RLS forzada, FKs compuestas, unicidad por empresa y `source`, checks e índices.

## Decisiones aprobadas (DV1–DV5)

- **DV1** — Método inicial y alcance: promedio ponderado por defecto; configuración por empresa con
  override opcional por depósito (`weighted-average` | `fifo`); capas y estado por
  empresa/depósito/artículo.
- **DV2** — Stock negativo y fechas retroactivas: se rechazan ambos. Una salida sin costo o capa
  suficiente y un movimiento con fecha anterior al último movimiento del artículo/depósito devuelven
  error nombrado; sin recálculo histórico.
- **DV3** — Moneda funcional por empresa; un costo en otra moneda se convierte al registrarse con
  `ExchangeRate` del kernel y la cotización queda congelada en el evento.
- **DV4** — Ajustes de costo append-only con motivo y fecha; período cerrado opcional configurado por
  empresa: un ajuste que toca un período cerrado se rechaza.
- **DV5** — El costo de ventas se expone por consulta (período/empresa) y por outbox versionado al
  host en la misma UoW del hecho.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T7.
- **L2** — 2026-12-30: pedido del dueño: «bien vamso a continuar trabajando recuerda siempre usar
  las skill de pragmatic programing y dime que queda penndiente para atacar». Se elige T7
  Valuation como próxima tarea.
- **L3** — 2026-12-30: decisiones del dueño DV1–DV5: promedio ponderado por defecto con override
  opcional por depósito; rechazar stock negativo y fechas retroactivas; moneda funcional por empresa
  con cotización congelada al registrar; ajustes append-only con motivo y período cerrado opcional;
  costo de ventas por consulta y outbox versionado en la misma UoW. `## Abiertos` cerrado.
- **L4** — 2026-12-30: T7.1 (scaffold Valuation) en rama `feat/valuation-engine`, commit `ee4dafd`,
  PR #113. Paquetes `@pazos-dev/valuation-core` y `@pazos-dev/valuation-postgres` con barriles vacíos,
  tsconfigs, runners y tests de API pública; `AGENTS.md`, `README.md`, LICENSE y skill local
  `pragmatic-engineering` adaptada; `pnpm-lock.yaml` con los dos importers. Gates observados:
  valuation-core 1/1, valuation-postgres 1/1, `pnpm check` raíz exit 0 (5m 08s), `pnpm lint` y
  `pnpm format:check` exit 0.
- **L5** — 2026-12-30: T7.2 (dominio de costos) en rama `feat/valuation-t7-2`; dominio puro en
  `packages/core/src/domain`: `CostMethodConfig` + `CostMethodResolver` (DV1), `CostEntry` con
  conversión por `ExchangeRate` congelada y `UnitCost` derivado (DV3), regla
  `MovementChronologyRules.assertNotRetroactive` (DV2), `CostLayer`/`FifoCostState` con consumo
  exacto vía `Money.allocate`, `WeightedAverageState` con prorrateo HALF_UP y reconciliación exacta
  (vector 10×100 + 10×150 = 20 a 125), `CostOfSaleRecord`, `CostAdjustment` append-only,
  `ClosedPeriod` y `CostAdjustmentRules.assertAdjustmentAllowed` (DV4). 25 tests `node:test` verde y
  superficie pública fijada en `public-api.test.mjs`; `pnpm check` raíz exit 0, `pnpm lint` y
  `pnpm format:check` verdes. Sin puertos ni adaptador (T7.3) ni Postgres (T7.4). Slice: una
  PR apilada sobre `feat/valuation-engine`; el dominio es una unidad indivisa (capa + pruebas +
  superficie pública), se revisa como una sola pieza.
- **L6** — 2026-12-30: T7.3 (comandos, consultas y adaptador en memoria) en rama `feat/valuation-t7-3`
  (apilada sobre `feat/valuation-t7-2`): capa `application` con puertos, `CostingUnitOfWork`
  transaccional, idempotencia por origen/clave con fingerprint canónico, outbox versionado v1
  `valuation.cost-of-sale-recorded` (DV5), comandos `setMethodConfig`, `setFunctionalCurrency`,
  `recordEntry`, `recordIssue`, `recordAdjustment` y consultas de costo unitario, valor de
  existencias, costo de ventas por período, capas y ajustes; adaptador `adapters/memory` con
  aislamiento por empresa y rollback atómico. 55 tests `node:test` (25 dominio + 30 aplicación).
  Revisión nativa `review-6d9509587cc9a00a` (lente reliability) detectó 1 crítico R3-001
  (`setFunctionalCurrency` pisaba la moneda con estados existentes en otra moneda): corregido con
  `FunctionalCurrencyConflictError` y test de regresión; validación dirigida aprobada y autoridad
  quemada. Avisos no bloqueantes informativos: R3-002 (tests de aislamiento usan stores separados
  en vez de partición dentro de un mismo store) y R3-003 (ramas de rechazo del outbox sin cubrir)
  quedan como deuda declarada. Gates: valuation-core 55/55, `pnpm check` raíz exit 0, `pnpm lint` y
  `pnpm format:check` verdes.
- **L7** — 2026-12-30: T7.4 (adaptador PostgreSQL con RLS) en rama `feat/valuation-t7-4` (apilada sobre
  `feat/valuation-t7-3`): paquete `@pazos-dev/valuation-postgres` con schema `valuation`, migraciones
  `0001_init` y `0002_idempotency_outbox` up/down con runner versionado/checksum y lock consultivo;
  RLS `ENABLE` + `FORCE` con `app.company_id` local a transacción, rol de aplicación sin
  `BYPASSRLS`, FKs compuestas por empresa y checks; `PgValuationDb` implementa `CostingUnitOfWork`
  en una transacción con locks consultivos por (empresa, artículo, depósito) y por fuente, más
  repositorios de configuración, estados promedio/FIFO, ledger, ajustes, períodos, idempotencia y
  outbox; `@pazos-dev/money` queda como dependencia directa declarada del paquete. Tests reales:
  19/19 (migraciones desde cero/checksum/down+up/concurrente, paridad memoria/Postgres con
  vectores DV1–DV5, concurrencia de entradas/salida de últimas unidades/fuente duplicada/clave
  idempotente, atomicidad y rollback de outbox, RLS y aislamiento multiempresa). `lastMovementAt`
  considera entradas y salidas (no ajustes), en paridad con el adaptador en memoria. Gates:
  valuation-postgres 19/19, valuation-core 55/55, `pnpm check` raíz exit 0, `pnpm lint` y
  `pnpm format:check` verdes.
- **L8** — 2026-12-30: T7.5 (documentación y cierre) en rama `feat/valuation-t7-5` (apilada sobre
  `feat/valuation-t7-4`): README del motor, de `core` y de `postgres` y `docs/integrator.md` con
  modelo DV1–DV5, fórmulas y vectores de aceptación, superficie pública, catálogo de errores,
  contratos con Billing/Inventory/host, persistencia/RLS y limitaciones declaradas. La verificación
  documental detectó dos discrepancias que se corrigieron en `feat/valuation-t7-3` (PR #115):
  (1) DV1 — sin configuración aplicable rige promedio ponderado por defecto y se retiró
  `MissingCostMethodConfigError`; (2) DV4 — se agregó el comando público `CostingCommands.closePeriod`
  con DTOs `ClosePeriodDto`/`ClosedPeriodDto`. Commits de corrección `9bcb7adf` y `42f1523c`.
  Verificación sobre la combinación corregida: valuation-core 55/55, valuation-postgres 19/19,
  `pnpm check` raíz exit 0 (reintento tras flake de `identity-node` bajo carga), `pnpm lint` y
  `pnpm format:check` verdes. T7 (T7.1–T7.5) completa en implementación; PRs apiladas #113–#117
  pendientes de revisión y merge del dueño.
- **L9** — 2026-12-30: correcciones de la revisión del dueño sobre las PRs #113–#117, aplicadas sin
  reescribir ramas pusheadas (fixes por task y merges hacia las ramas dependientes):
  - T7.2 `3f6fa00b`: `FifoCostState` valida secuencias de capas estrictamente ascendentes y únicas
    (`UnorderedFifoCostLayersError`); `receive` deriva la secuencia de la última capa; `CostAdjustment`
    requiere `source: SourceReference` durable (`InvalidCostAdjustmentSourceError`).
  - T7.3 `a737f536`: dedupe durable por `source` en ajustes (replay `alreadyRecorded` tras purga de
    idempotencia, conflicto de payload → `SourceReferenceConflictError`); puerto `ConfigurationLock`
    (exclusivo primero en `setMethodConfig`/`setFunctionalCurrency`, compartido primero en
    `recordEntry`); `CostingUnitOfWork.runReadOnly` opcional + `runWithReadSnapshot` usado por todas
    las consultas; 64/64 tests core.
  - T7.4 `f21db177`: `ConfigurationLock` con advisory locks transaccionales por empresa (namespace
    propio, shared reentrante y upgrade exclusivo); `runReadOnly` en `PgValuationDb` con transacción
    `REPEATABLE READ READ ONLY` y `app.company_id` local; persistencia FIFO por diff (insertar solo
    capas nuevas, actualizar solo las modificadas, borrar solo las ausentes) con test por `xmin` y
    benchmark reproducible (1k/10k capas: issue de 1 unidad 135.02 ms / 606.58 ms, filas
    actualizadas/insertadas/borradas 1/0/0; `packages/postgres/benchmarks/fifo-2026-12-30.md`);
    migración `0003_adjustment_source` con backfill, check de kind y unicidad por empresa; 29/29 tests
    postgres reales.
  - T7.5: ramas #116/#117 actualizadas por merge de los fixes de #115; docs corregidas (contradicción
    de `closePeriod` eliminada y nuevos comportamientos documentados).
- **L10** — 2026-12-30: integración de salidas (T7.6) aprobada por el dueño en sesión de revisión:
  (1) se implementa ahora; (2) comandos separados por propósito (`recordLoss`,
  `recordServiceConsumption`, `recordPurchaseReturn`, `recordTransfer`, `recordCustomerReturn`;
  `recordIssue` sigue siendo venta); (3) la transferencia soporta métodos distintos origen/destino
  con bloques exactos de costo; (4) devolución a proveedor: target original si existe, si no método
  vigente con la referencia de compra. Se abre rama `feat/valuation-t7-6` apilada sobre
  `feat/valuation-t7-5`. Spec en `## T7.6`.
- **L11** — 2026-12-30: T7.6 (integración de salidas) en rama `feat/valuation-t7-6`: core
  `66c29750` con `CostOutflowRecord`, `CostTransferRecord`, nuevos métodos de estado FIFO/promedio,
  comandos `recordLoss`, `recordServiceConsumption`, `recordPurchaseReturn`, `recordTransfer`,
  `recordCustomerReturn`, 5 topics outbox v1 nuevos, consultas `costOutflows`/`costTransfers`,
  idempotencia durable por `source`, DV2 y adaptador en memoria (97/97 tests core); PostgreSQL
  `e526c382` con migración `0004_outflows_transfers` (4 tablas con RLS forzada, checks, FKs
  compuestas, unicidad por empresa+source e índices; quita `cost_layers_entry_fk` por entry ids
  sinteticos de transferencia y `down` la restaura), repositorios de outflows/transfers,
  `lastMovementAt` ampliado y tests de paridad/concurrencia/RLS/atomicidad (54/54 tests postgres
  reales); transferencia con orden determinista de locks por `warehouseId`; docs `7491650a` con
  tabla de mapeo host Inventory/Billing → Valuation.
