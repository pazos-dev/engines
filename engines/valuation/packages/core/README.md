# @pazos-dev/valuation-core

Núcleo embebible del motor de valoración y costos Valuation: dominio puro y aplicación CQRS, sin
framework, I/O, reloj ni base de datos. Incluye el dominio de costeo, los puertos de aplicación, los
comandos y consultas, los errores con nombre y el adaptador funcional en memoria; la persistencia
PostgreSQL vive en el paquete hermano `@pazos-dev/valuation-postgres`.

- Dependencia autorizada: `@pazos-dev/money` — `Money` para importes y totales, `Decimal` para
  costos unitarios y cantidades exactas, `Currency` y `ExchangeRate` para la moneda funcional y la
  conversión congelada (DV3).
- Sin dependencias de framework, base de datos, otro motor ni `pg`. El dominio no lee el reloj: los
  instantes se reciben explícitos y la capa de aplicación usa `Clock` e `IdGenerator` inyectables.

## Conceptos de dominio

- **Configuración de método (DV1):** `CostMethodConfig` inmutable (`method` `weighted-average` |
  `fifo`, `warehouseId` opcional, `recordedAt`), resuelta por `CostMethodResolver` (override del
  depósito sobre default de empresa; snapshot más reciente dentro del alcance). Sin configuración
  aplicable rige `weighted-average` (DV1).
- **Entrada de costo (DV3):** `CostEntry` inmutable con `id`, `articleId`, `warehouseId`, `source`,
  `quantity`, `documentMoney`, `exchangeRate` opcional congelado, `functionalMoney`, `unitCost`
  derivado (12 decimales `HALF_UP`), `occurredAt`, `recordedAt`. Misma moneda funcional = sin tasa;
  moneda distinta = `ExchangeRate` obligatorio de documento a funcional.
- **Capa FIFO:** `CostLayer` inmutable con `quantity`, `remainingQuantity`, `remainingCost`,
  `sequence`, `entryId`, `source` y fechas; `consume(quantity)` devuelve una capa nueva y el costo del
  tramo con `Money.allocate` exacto (`CostLayerRules.allocateCost`).
- **Estado de promedio ponderado:** `WeightedAverageState` inmutable con `quantity` (`Decimal`) y
  `totalCost` (`Money`); el costo unitario se deriva; `receive`, `issue` y `applyAdjustment` devuelven
  estados nuevos. La salida parcial prorratea con un único `HALF_UP` sobre unidades menores y
  reconcilia `costo + remanente = total`.
- **Estado FIFO:** `FifoCostState` inmutable con capas en orden de llegada; `create` exige
  secuencias estrictamente ascendentes y únicas (`UnorderedFifoCostLayersError`), `receive` asigna la
  secuencia de la última capa + 1, consume desde la más antigua y aplica ajustes a la capa objetivo.
- **Costo de ventas (DV5):** `CostOfSaleRecord` inmutable con `cost`, `method`, `consumedLayers`
  (solo FIFO; valida que suma cantidad y costo), `source`, `quantity` y fechas.
- **Ajuste append-only (DV4):** `CostAdjustment` inmutable con `source: SourceReference` obligatorio
  (identidad durable del hecho, única por empresa), `amount` `Money` no nulo (signo libre), `reason`
  no vacío, `occurredAt`/`recordedAt`, `targetEntryId` opcional; nunca edita un costo registrado.
  `source` ausente o inválido falla con `InvalidCostAdjustmentSourceError`.
- **Período cerrado (DV4):** `ClosedPeriod` con ventana `[startsAt, endsAt)` UTC y `closedAt`;
  `CostAdjustmentRules.assertAdjustmentAllowed` rechaza ajustes dentro de la ventana con
  `CostAdjustmentClosedPeriodError`.
- **Cronología (DV2):** `MovementChronologyRules.assertNotRetroactive` rechaza un movimiento anterior
  al último del artículo/depósito con `RetroactiveMovementDateError`.

Objetos de valor y reglas: `ArticleId`, `WarehouseId`, `CostEntryId`, `CostLayerId`,
`CostAdjustmentId`, `CostOfSaleRecordId`, `CostMethodConfigId`, `ClosedPeriodId`, `CompanyScope`,
`Quantity` (decimal positivo exacto), `UnitCost` (decimal no negativo), `SourceReference`
(`SOURCE_REFERENCE_KINDS`: `purchase`, `movement`, `manual`), `InstantRules` (instantes UTC
explícitos) y `TextRules` (texto no vacío sin normalizar).

Todos los identificadores y valores son opacos/inmutables, se congelan con `Object.freeze(this)` y
las fechas se copian en entrada y salida. Los errores de dominio descienden de `DomainError` y usan
una clase por concepto con constructores con nombre (`CostMethodConfigError`, `CostEntryError`,
`CostLayerError`, `FifoCostStateError`, `WeightedAverageStateError`, `CostOfSaleRecordError`,
`CostAdjustmentError`, `ClosedPeriodError`, `MovementChronologyError`, `QuantityError`,
`UnitCostError`, `SourceReferenceError`, `CompanyScopeError` y los `*IdError`). Nombres estables
nuevos de esta revisión: `UnorderedFifoCostLayersError` (`FifoCostStateError`) e
`InvalidCostAdjustmentSourceError` (`CostAdjustmentError`).

## Aplicación

### Comandos (`CostingCommands`)

Métodos estáticos; reciben `unitOfWork: CostingUnitOfWork`, `scope: CompanyScope` y un DTO:

| Método | Entrada | Resultado |
| --- | --- | --- |
| `setMethodConfig` | `SetMethodConfigDto` (`method`, `warehouseId?`) | `CostMethodConfigDto` |
| `setFunctionalCurrency` | `SetFunctionalCurrencyDto` (`currency: CurrencyJSON`) | `CurrencyJSON` |
| `closePeriod` | `ClosePeriodDto` (`startsAt`, `endsAt`) | `ClosedPeriodDto` (`id`, `startsAt`, `endsAt`, `closedAt`) |
| `recordEntry` | `RecordCostEntryDto` | `RecordCostEntryResult` (`created` \| `alreadyRecorded`) |
| `recordIssue` | `RecordCostIssueDto` | `RecordCostIssueResult` (`created` \| `alreadyRecorded`) |
| `recordAdjustment` | `RecordCostAdjustmentDto` (con `source` e `idempotencyKey` obligatoria) | `RecordCostAdjustmentResult` (`created` \| `alreadyRecorded`) |

`recordEntry` y `recordIssue` ejecutan idempotencia por clave opcional; `recordAdjustment` exige
`idempotencyKey`. En los tres, la clave usa fingerprint canónico SHA-256, replay del resultado
guardado y conflicto tipado ante payload distinto (`IdempotencyKeyConflictError`, código
`IDEMPOTENCY_KEY_CONFLICT`). Además de la clave, las inserciones deduplican por `SourceReference` del
origen (única por empresa) y fallan con `SourceReferenceConflictError` si el payload difiere. En
ajustes, la `source` es la identidad durable: un replay con la misma fuente devuelve
`alreadyRecorded` aunque la clave idempotente se haya purgado. `recordIssue` encola el mensaje
`valuation.cost-of-sale-recorded`, `payloadVersion: 1`, en el `OutboxStore` de la misma unidad de
trabajo.

### Consultas (`CostingQueries`)

| Método | Consulta | Resultado |
| --- | --- | --- |
| `unitCost` | `CostStateQueryDto` (`articleId`, `warehouseId`) | `UnitCostDto \| null` |
| `inventoryValue` | `InventoryValueQueryDto` (`articleId?`, `warehouseId?`) | `InventoryValueDto` (`items`, `totalValue`) |
| `costOfSales` | `CostOfSalesQueryDto` (`from`, `to`, ventana `[from, to)`) | `CostOfSalesDto` (`from`, `to`, `records`, `total`) |
| `costLayers` | `CostStateQueryDto` | `readonly CostLayerDto[]` (vacío en promedio ponderado) |
| `costAdjustments` | `CostAdjustmentQueryDto` (`articleId?`, `warehouseId?`) | `readonly CostAdjustmentDto[]` ordenados por `occurredAt` e `id` |

Todas las consultas se ejecutan con `runWithReadSnapshot(unitOfWork, scope, work)`, que usa
`CostingUnitOfWork.runReadOnly` si el adaptador lo implementa y cae a `run` si no. Las consultas de
valor y costo de ventas usan la moneda funcional configurada para totalizar importes; si no hay
estados ni moneda configurada, fallan con `MissingFunctionalCurrencyError`. Los DTO no incluyen
`companyId` ni entidades.

### DTOs

`SourceReferenceDto`, `SetMethodConfigDto`, `CostMethodConfigDto`, `SetFunctionalCurrencyDto`,
`ClosePeriodDto`, `ClosedPeriodDto`, `CostEntryDto`, `RecordCostEntryDto`, `RecordCostEntryResult`, `ConsumedCostLayerDto`,
`CostOfSaleRecordDto`, `RecordCostIssueDto`, `RecordCostIssueResult`, `CostAdjustmentDto`,
`RecordCostAdjustmentDto`, `RecordCostAdjustmentResult`, `CostStateQueryDto`,
`InventoryValueQueryDto`, `CostOfSalesQueryDto`, `CostAdjustmentQueryDto`, `UnitCostDto`,
`InventoryValueDto`, `CostOfSalesDto` y `CostLayerDto` (definidos en `application/costing/dto.ts` y
reexportados por la raíz). `CostAdjustmentDto` y `RecordCostAdjustmentDto` incluyen `source`;
`ClosePeriodDto`/`ClosedPeriodDto` cubren el período cerrado.

### Puertos

Del módulo `costing` (`application/costing/ports.ts`): `CostingUnitOfWork`, `CostingTransaction`,
`CostState`, `CostStateFilter`, `CostMethodConfigRepository`, `CostingSettingsRepository`,
`CostStateRepository`, `CostEntryInsertion`, `CostEntryRepository`, `CostOfSaleInsertion`,
`CostOfSaleRecordRepository`, `CostAdjustmentRepository`, `CostLedger`, `ClosedPeriodRepository`,
`ConfigurationLock` (`acquireShared`/`acquireExclusive`).

Compartidos (`application/shared`): `Clock`, `IdGenerator`, `IdempotencyKeyParts`,
`IdempotencyClaimRequest`, `IdempotencyClaimResult`, `IdempotencyCompleteRequest`, `IdempotencyStore`,
`OutboxPayload`, `OutboxMessageStatus`, `OutboxMessage`, `StoredOutboxMessage`, `OutboxStore`.
`CostingUnitOfWork.run(scope, work)` ejecuta hecho, idempotencia y outbox en una sola transacción;
`runReadOnly(scope, work)` es opcional y lo consumen las consultas a través de
`runWithReadSnapshot`. `setMethodConfig`/`setFunctionalCurrency` toman el lock de configuración
exclusivo primero y `recordEntry` el compartido primero.

### Errores de aplicación

- `CostingApplicationError` con nombres estables: `MissingFunctionalCurrencyError`,
  `FunctionalCurrencyConflictError`, `CostMethodConflictError`, `SourceReferenceConflictError`,
  `CostStateNotFoundError`, `InvalidCostingCommandError`, `InvalidCostingQueryError`.
- `IdempotencyError` con `code`: `IDEMPOTENCY_KEY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS`,
  `IDEMPOTENCY_RECORD_INCOMPLETE`, `INVALID_IDEMPOTENCY_KEY` (nombres `IdempotencyKeyConflictError`,
  `IdempotencyInProgressError`, `IdempotencyRecordIncompleteError`, `InvalidIdempotencyKeyError`).
- `OutboxError` con `code`: `INVALID_OUTBOX_PAYLOAD`, `INVALID_OUTBOX_REQUEST`,
  `OUTBOX_DUPLICATE_MESSAGE` (nombres `InvalidOutboxPayloadError`, `InvalidOutboxRequestError`,
  `OutboxDuplicateMessageError`).

Ambos errores de aplicación descienden de `ApplicationError` y de `DomainError`. El catálogo
completo y ejemplos de uso están en el [README del motor](../../README.md) y en la
[guía de integración](../../docs/integrator.md).

### Adaptador en memoria

`createMemoryCostingStore(options?: MemoryCostingStoreOptions)` devuelve `MemoryCostingStore`:

```ts
const store = createMemoryCostingStore({ clock, idGenerator });
const uow = store.unitOfWork;
const messages = store.listOutboxMessages(scope);
```

Opciones: `clock?: Clock` (por defecto reloj del sistema) e `idGenerator?: IdGenerator` (por defecto
`memory-<n>`). Serializa las unidades de trabajo en una cola, trabaja sobre una copia del estado por
empresa y hace rollback atómico si `work` lanza. `runReadOnly` usa la misma cola sobre una copia
clonada y descarta los cambios al terminar; el lock de configuración es un no-op porque la cola ya
serializa. Aísla configuración, moneda, estados, entradas,
ventas, ajustes, períodos, idempotencia y outbox por `CompanyScope`. `listOutboxMessages(scope)`
expone los mensajes guardados de esa empresa (sólo para este adaptador; el de PostgreSQL no tiene
ese método). No es durable ni reemplaza PostgreSQL.

### Exportaciones de la raíz

La API pública se fija en `tests/public-api.test.mjs` y se exporta desde `src/index.ts` con nombres
en inglés y barrels `index.ts` por carpeta:

- **Aplicación:** `CostingCommands`, `CostingQueries`, `CostingApplicationError`, `ApplicationError`,
  `IdempotencyError`, `OutboxError`, `createMemoryCostingStore`, `runWithReadSnapshot`.
- **Dominio/costeo:** `CostMethodConfig`, `CostMethodConfigRules`, `CostMethodConfigError`,
  `CostMethodResolver`, `COST_METHODS`, `CostEntry`, `CostEntryRules`, `CostEntryError`, `CostLayer`,
  `CostLayerRules`, `CostLayerError`, `CostOfSaleRecord`, `CostOfSaleRecordRules`,
  `CostOfSaleRecordError`, `CostAdjustment`, `CostAdjustmentRules`, `CostAdjustmentError`,
  `ClosedPeriod`, `ClosedPeriodError`, `FifoCostState`, `FifoCostStateError`,
  `WeightedAverageState`, `WeightedAverageStateError`, `MovementChronologyRules`,
  `MovementChronologyError`.
- **Compartido:** `DomainError`, `ArticleId`, `ArticleIdError`, `WarehouseId`, `WarehouseIdError`,
  `CostEntryId`, `CostEntryIdError`, `CostLayerId`, `CostLayerIdError`, `CostAdjustmentId`,
  `CostAdjustmentIdError`, `CostOfSaleRecordId`, `CostOfSaleRecordIdError`, `CostMethodConfigId`,
  `CostMethodConfigIdError`, `ClosedPeriodId`, `ClosedPeriodIdError`, `CompanyScope`,
  `CompanyScopeError`, `Quantity`, `QuantityError`, `UnitCost`, `UnitCostError`, `SourceReference`,
  `SourceReferenceError`, `SOURCE_REFERENCE_KINDS`, `InstantRules`, `TextRules`.

Los tipos (DTO, puertos, props y variantes) acompañan la exportación de runtime.

## Tests

`node:test` sobre `dist/` (`tests/**/*.test.mjs`, incluido `tests/public-api.test.mjs`). Construir
antes de probar:

```bash
pnpm --filter @pazos-dev/valuation-core run build
pnpm --filter @pazos-dev/valuation-core run test
```

La suite actual tiene 64 tests: dominio (`tests/domain/**`) y aplicación/contrato
(`tests/application/**`), incluidos el vector de aceptación 10×100 + 10×150 = 20 a 125, FIFO con
reparto exacto y validación de secuencias, DV2–DV5, identidad durable por `source` en ajustes,
locks de configuración, `runReadOnly`/`runWithReadSnapshot`, idempotencia, rollback, aislamiento por
empresa y superficie pública.

El hub del motor, los contratos transversales y los gates están en el
[README de Valuation](../../README.md); la guía de integración está en
[`docs/integrator.md`](../../docs/integrator.md).
