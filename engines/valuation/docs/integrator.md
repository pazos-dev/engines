# Guía de integración — Valuation

Guía práctica para que el host use `@pazos-dev/valuation-core` y,
si necesita persistencia, `@pazos-dev/valuation-postgres`. El contrato completo está en el
[README del motor](../README.md); el plan y las decisiones DV1–DV5, en
[`odd/tasks/valuation.md`](../odd/tasks/valuation.md).

## 1. Construcción de la API de costeo

El host arma un `CostingUnitOfWork` (memoria para desarrollo/tests o PostgreSQL para producción) y un
`CompanyScope` por empresa; los comandos y consultas del core se invocan con ambos.

### Con el adaptador en memoria

```ts
import {
  CompanyScope,
  CostingCommands,
  CostingQueries,
  createMemoryCostingStore,
} from "@pazos-dev/valuation-core";

const store = createMemoryCostingStore(); // opcional: { clock, idGenerator }
const scope = new CompanyScope("company-1", "user-1"); // actorId opcional
const uow = store.unitOfWork;

await CostingCommands.setFunctionalCurrency(uow, scope, {
  currency: { code: "USD", scale: 2 },
});
await CostingCommands.setMethodConfig(uow, scope, { method: "weighted-average" });
await CostingCommands.recordEntry(uow, scope, {
  articleId: "article-1",
  warehouseId: "warehouse-1",
  source: { kind: "purchase", referenceId: "invoice-100/line-1" },
  quantity: "10",
  documentMoney: { minorUnits: "100000", currency: { code: "USD", scale: 2 } },
  occurredAt: "2026-01-01T10:00:00.000Z",
  idempotencyKey: "purchase-100-line-1",
});
const sale = await CostingCommands.recordIssue(uow, scope, {
  articleId: "article-1",
  warehouseId: "warehouse-1",
  source: { kind: "movement", referenceId: "movement-55" },
  quantity: "4",
  occurredAt: "2026-01-05T10:00:00.000Z",
});
const state = await CostingQueries.unitCost(uow, scope, {
  articleId: "article-1",
  warehouseId: "warehouse-1",
});
```

`store.listOutboxMessages(scope)` permite inspeccionar en memoria los mensajes encolados por los
comandos que emiten outbox (`recordIssue`, salidas no-venta, `recordTransfer` y
`recordCustomerReturn`); en PostgreSQL los mensajes quedan en `valuation.outbox_message` para el
coordinador del host.

### Con PostgreSQL

```ts
import { PgValuationDb } from "@pazos-dev/valuation-postgres";
import { CompanyScope, CostingCommands, CostingQueries } from "@pazos-dev/valuation-core";

// connectionString lo aporta el host; el adaptador no lee variables de entorno.
const db = PgValuationDb.connect(connectionString);
// Alternativas para reutilizar recursos del host: PgValuationDb.fromPool(pool) o fromSession(session).
const scope = new CompanyScope("company-1");
try {
  await CostingCommands.recordIssue(db.unitOfWork, scope, {
    articleId: "article-1",
    warehouseId: "warehouse-1",
    source: { kind: "movement", referenceId: "movement-55" },
    quantity: "4",
    occurredAt: "2026-01-05T10:00:00.000Z",
  });
  const value = await CostingQueries.inventoryValue(db.unitOfWork, scope, {});
  const sales = await CostingQueries.costOfSales(db.unitOfWork, scope, {
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-01T00:00:00.000Z",
  });
} finally {
  await db.close(); // solo cierra el pool si lo creó connect()
}
```

Cada `run`/comando/consulta abre una transacción, fija `app.company_id` de forma transaccional y
aplica RLS. Las consultas usan `runReadOnly` (`REPEATABLE READ READ ONLY`) a través de
`runWithReadSnapshot`; mezclar escritura y snapshot de solo lectura en la misma transacción falla con
`ValuationTransactionModeError`. Los comandos de configuración toman el lock compartido/exclusivo por
empresa antes de los locks de par/origen. Una transacción anidada con la misma empresa se une a la
exterior; cambiar de empresa dentro de una transacción activa lanza `InvalidValuationScopeError`.
`fromPool`/`fromSession` no cierran el recurso del host en `close()`.

## 2. Secuencia de configuración

1. `CostingCommands.setFunctionalCurrency` con `{ currency: CurrencyJSON }` (`{ code, scale }`). Es
   requisito para registrar entradas y para totalizar consultas sin datos.
2. Opcionalmente, `CostingCommands.setMethodConfig` con `{ method: "weighted-average" | "fifo",
   warehouseId? }`. Sin `warehouseId` es el default de la empresa; con `warehouseId` es el override
   del depósito. Si no hay configuración aplicable rige `weighted-average` (DV1); la configuración
   solo hace falta para cambiar el método o definir un override.
3. Opcionalmente, períodos cerrados (DV4) con `CostingCommands.closePeriod`:

```ts
await CostingCommands.closePeriod(uow, scope, {
  startsAt: "2026-01-01T00:00:00.000Z",
  endsAt: "2026-02-01T00:00:00.000Z",
});
```

Un ajuste con `occurredAt` dentro de `[startsAt, endsAt)` se rechaza con
`CostAdjustmentClosedPeriodError`.

## 3. DTOs principales

Todos los importes usan `MoneyJSON` (`{ minorUnits: string, currency: { code: string, scale: number
} }`); cantidades y costos unitarios son strings decimales exactos; los instantes son ISO UTC; los
DTO de negocio no llevan `companyId`.

- **`SetMethodConfigDto`**: `{ method: "weighted-average" | "fifo", warehouseId?: string | null }`.
- **`SetFunctionalCurrencyDto`**: `{ currency: CurrencyJSON }`.
- **`ClosePeriodDto`**: `{ startsAt, endsAt }` → `ClosedPeriodDto`
  (`{ id, startsAt, endsAt, closedAt }`).
- **`RecordCostEntryDto`**:
  `{ articleId, warehouseId, source: { kind: "purchase" | "movement" | "manual", referenceId },
  quantity, documentMoney: MoneyJSON, exchangeRate?: ExchangeRateJSON | null, occurredAt,
  idempotencyKey? }`. `exchangeRate` es `{ from: CurrencyJSON, to: CurrencyJSON, factor: string }`,
  obligatorio y orientado de moneda del documento a moneda funcional cuando son distintas; prohibido
  cuando coinciden.
- **`RecordCostIssueDto`**:
  `{ articleId, warehouseId, source, quantity, occurredAt, idempotencyKey? }` (venta/COGS).
- **`RecordCostLossDto`** y **`RecordCostServiceConsumptionDto`**:
  `{ articleId, warehouseId, source, quantity, occurredAt, idempotencyKey? }`; crean un
  `CostOutflowRecordDto` con `purpose` `loss` o `service-consumption` y su evento outbox.
- **`RecordCostPurchaseReturnDto`**:
  mismo shape que loss más `targetEntryId?: string | null`; crea un `CostOutflowRecordDto` con
  `purpose: "purchase-return"`. En FIFO con target consume solo esa entrada/layer (error
  `InsufficientFifoEntryQuantityError` si no alcanza); sin target usa el método vigente. En promedio
  ponderado el target se guarda para trazabilidad pero el costo sale del promedio actual.
- **`RecordCostTransferDto`**:
  `{ articleId, originWarehouseId, destinationWarehouseId, source, quantity, occurredAt,
  idempotencyKey? }`; origen y destino deben ser distintos (`SameCostTransferWarehouseError`).
  Devuelve un `CostTransferRecordDto` con métodos de ambos lados y bloques exactos de costo (sin
  COGS). Acepta métodos distintos origen/destino.
- **`RecordCostCustomerReturnDto`** (= `RecordCostEntryDto`) → **`RecordCostCustomerReturnResult`**
  (= `RecordCostEntryResult`): entrada con `documentMoney`/`exchangeRate` opcional convertida con
  DV3; crea un `CostEntryDto` e ingresa stock al depósito (capa FIFO si corresponde), con su tema
  outbox propio.
- **`RecordCostAdjustmentDto`**:
  `{ articleId, warehouseId, source: { kind: "purchase" | "movement" | "manual", referenceId },
  targetEntryId?: string | null, amount: MoneyJSON, reason, occurredAt, idempotencyKey }`. `source` es
  la identidad durable del ajuste (única por empresa): un replay con la misma `source` devuelve
  `alreadyRecorded` aunque la clave idempotente se haya purgado, y la misma `source` con otro payload
  falla con `SourceReferenceConflictError`. `idempotencyKey` sigue siendo obligatoria en este comando
  (en `recordEntry` y `recordIssue` es opcional); `amount` no puede ser cero; `targetEntryId` es
  obligatorio en FIFO y apunta a una capa con remanente. `CostAdjustmentDto` es `{ id, articleId,
  warehouseId, source, targetEntryId, amount, reason, occurredAt, recordedAt }`.
- **Resultados**: `{ status: "created" | "alreadyRecorded", entry | record | adjustment }` con el DTO
  `CostEntryDto` / `CostOfSaleRecordDto` / `CostOutflowRecordDto` / `CostTransferRecordDto` /
  `CostAdjustmentDto` según el comando.
- **Consultas**:
  `unitCost({ articleId, warehouseId })` → `UnitCostDto | null`
  `{ articleId, warehouseId, method, quantity, value, unitCost }`;
  `inventoryValue({ articleId?, warehouseId? })` → `{ items: UnitCostDto[], totalValue }`;
  `costOfSales({ from, to })` → `{ from, to, records: CostOfSaleRecordDto[], total }` (solo ventas);
  `costLayers({ articleId, warehouseId })` → `CostLayerDto[]` (vacío en promedio ponderado);
  `costAdjustments({ articleId?, warehouseId? })` → `CostAdjustmentDto[]` ordenados por
  `occurredAt` e `id`;
  `costOutflows({ purpose?, articleId?, warehouseId?, from?, to? })` →
  `{ records: CostOutflowRecordDto[], total }`, filtros opcionales y ventana `[from, to)` sobre
  `occurredAt`, ordenado por `occurredAt` e `id`; `purpose` inválido o `from >= to` (si se dan ambos) fallan con
  `InvalidCostingQueryError`;
  `costTransfers({ articleId?, warehouseId?, from?, to? })` → `{ records: CostTransferRecordDto[] }`,
  ordenado por `occurredAt` e `id`, con `warehouseId` matcheando origen **o** destino.
- **`CostOfSaleRecordDto`**: `{ id, articleId, warehouseId, source, quantity, cost, method,
  consumedLayers: { layerId, quantity, cost }[], occurredAt, recordedAt }`.
- **`CostOutflowRecordDto`**: `{ id, purpose, articleId, warehouseId, source, quantity, cost, method,
  consumedLayers: { layerId, quantity, cost }[], targetEntryId: string | null, occurredAt,
  recordedAt }`; `targetEntryId` solo puede ser no nulo en `purchase-return`.
- **`CostTransferRecordDto`**: `{ id, articleId, originWarehouseId, destinationWarehouseId, source,
  quantity, cost, originMethod, destinationMethod, consumedLayers: { layerId, quantity, cost }[],
  occurredAt, recordedAt }`; `consumedLayers` describe las capas consumidas del origen FIFO (vacío si
  el origen es promedio ponderado).

## 4. Mapeo de hechos del host a comandos de Valuation

El host es el único coordinador entre Inventory/Billing y Valuation. Inventory sigue siendo
**quantity-only**: administra cantidades y movimientos físicos, no manda dinero ni llama a
Valuation; Billing aporta documentos/componentes de costo. El host traduce `Inventory
movement.reason/kind` y los documentos de Billing a una intención de costo cerrada; Valuation no
interpreta texto libre ni importa otros motores.

| Hecho en el host (Inventory/Billing) | Comando de Valuation | Notas del contrato |
| --- | --- | --- |
| `purchase` / recepción con costo (Billing aporta el importe del documento) | `recordEntry` | Cantidad exacta, `documentMoney`, `exchangeRate` DV3 si la moneda difiere y `source` `purchase` del documento/línea |
| `sale` | `recordIssue` | Venta/COGS (DV5); emite `valuation.cost-of-sale-recorded` |
| `repair` (consumo de repuesto/servicio) | `recordServiceConsumption` | Salida no-venta; no es COGS; emite `valuation.cost-service-consumption-recorded` |
| `writeOff` / faltante de conteo (count loss adjustment) | `recordLoss` | Salida no-venta; no es COGS; emite `valuation.cost-loss-recorded` |
| Devolución a proveedor (supplier return) | `recordPurchaseReturn` | `targetEntryId` original si se conoce; si no, se omite y consume por el método vigente; en promedio ponderado el target solo traza |
| Devolución de cliente / sobrante de conteo (count gain) | `recordCustomerReturn` | Crea una entrada con costo/DV3; aumenta stock; emite `valuation.customer-return-cost-recorded`; no es COGS |
| Traslado `originWarehouseId` → `destinationWarehouseId` (transfer kind) | `recordTransfer` | Puede cruzar métodos distintos preservando bloques exactos de costo; no es COGS; emite `valuation.cost-transferred-recorded` |

Reglas de integración:

- **Inventory no calcula ni envía dinero** (salvo el costo que el host obtenga de Billing/documento
  para una entrada o devolución de cliente). Si un ingreso no trae costo, Valuation no lo inventa:
  el host debe proveer el importe correspondiente.
- **Sin imports cruzados:** todo pasa por ids opacos (`articleId`, `warehouseId`, `SourceReference`
  con `kind` `purchase` | `movement` | `manual`) y snapshots; Valuation no lee tablas de otro schema
  ni interpreta reglas de Inventory/Billing.
- **Idempotencia uniforme:** cada operación es idempotente por `SourceReference` durable más
  `idempotencyKey` opcional. Un replay con el mismo payload devuelve `alreadyRecorded` sin duplicar
  stock, registro ni outbox; la misma fuente con otro payload falla con
  `SourceReferenceConflictError`, y la misma clave con otro fingerprint falla con
  `IdempotencyKeyConflictError` (`IDEMPOTENCY_KEY_CONFLICT`).
- **COGS separado:** `costOfSales` y `valuation.cost-of-sale-recorded` son solo ventas;
  `recordLoss`, `recordServiceConsumption`, `recordPurchaseReturn`, `recordTransfer` y
  `recordCustomerReturn` no aparecen en `costOfSales` (las salidas no-venta se consultan con
  `costOutflows` y las transferencias con `costTransfers`).

## 5. Tabla de errores para el host

El `name` del error es estable; `code` solo existe en `IdempotencyError` y `OutboxError` (y en los
errores del runner de migraciones).

| Nombre (`error.name`) | Origen | `code` / significado |
| --- | --- | --- |
| `MissingFunctionalCurrencyError` | `CostingApplicationError` | No hay moneda funcional configurada o no se puede totalizar una consulta vacía |
| `FunctionalCurrencyConflictError` | `CostingApplicationError` | Cambio de moneda funcional con estados existentes en otra moneda |
| `CostMethodConflictError` | `CostingApplicationError` | Cambio de método sobre un estado con stock |
| `SourceReferenceConflictError` | `CostingApplicationError` | Misma referencia de origen con payload distinto |
| `CostStateNotFoundError` | `CostingApplicationError` | Salida o ajuste sin estado de costo |
| `InvalidCostingCommandError` / `InvalidCostingQueryError` | `CostingApplicationError` | Entrada de comando/consulta mal formada |
| `InvalidCostMethodError` | `CostMethodConfigError` | Método fuera de `weighted-average` / `fifo` |
| `MissingCostEntryExchangeRateError` | `CostEntryError` | Entrada en moneda extranjera sin `exchangeRate` |
| `InvalidCostEntryExchangeRateError` | `CostEntryError` | Tasa mal orientada o prohibida en moneda funcional |
| `RetroactiveMovementDateError` | `MovementChronologyError` | Movimiento anterior al último del artículo/depósito |
| `InsufficientWeightedAverageQuantityError` | `WeightedAverageStateError` | Salida mayor al stock en promedio ponderado |
| `InsufficientFifoQuantityError` | `FifoCostStateError` | Salida mayor al stock en FIFO |
| `DuplicateFifoLayerEntryError` | `FifoCostStateError` | Entrada repetida en un estado FIFO |
| `UnorderedFifoCostLayersError` | `FifoCostStateError` | Capas FIFO con secuencias no ascendentes o repetidas |
| `InsufficientFifoEntryQuantityError` | `FifoCostStateError` | Devolución a proveedor con `targetEntryId` FIFO inexistente o sin remanente suficiente |
| `InvalidFifoEntryTargetError` / `InvalidFifoQuantityError` / `InvalidFifoCostChunksError` | `FifoCostStateError` | Target de entrada, cantidad o chunks inválidos en consumo/transferencia FIFO |
| `SameCostTransferWarehouseError` | `CostTransferRecordError` | Transferencia con depósito origen igual al destino |
| `InvalidCostOutflowPurposeError` / `InvalidCostOutflowTargetError` / `UnexpectedCostOutflowTargetError` | `CostOutflowRecordError` | `purpose` fuera de `loss`/`service-consumption`/`purchase-return`, o `targetEntryId` inválido o usado fuera de `purchase-return` |
| `InvalidCostOutflowRecordError` / `InvalidCostOutflowRecordQuantityError` / `InvalidCostOutflowRecordCostError` / `NegativeCostOutflowRecordCostError` / `InvalidCostOutflowRecordConsumedLayersError` / `UnexpectedWeightedAverageCostOutflowLayersError` / `MissingFifoCostOutflowLayersError` / `CostOutflowConsumedLayersMismatchError` / `InvalidCostOutflowRecordOccurredAtError` / `InvalidCostOutflowRecordRecordedAtError` | `CostOutflowRecordError` | Validación de registro, importe, fechas y consumos de una salida no-venta |
| `InvalidCostOutflowRecordIdError` | `CostOutflowRecordIdError` | Id opaco de salida vacío o inválido |
| `InvalidCostTransferRecordError` / `InvalidCostTransferRecordQuantityError` / `InvalidCostTransferRecordCostError` / `NegativeCostTransferRecordCostError` / `InvalidCostTransferRecordConsumedLayersError` / `UnexpectedWeightedAverageCostTransferLayersError` / `MissingFifoCostTransferLayersError` / `CostTransferConsumedLayersMismatchError` / `InvalidCostTransferRecordOccurredAtError` / `InvalidCostTransferRecordRecordedAtError` | `CostTransferRecordError` | Validación de registro, importe, fechas y consumos de origen de una transferencia |
| `InvalidCostTransferRecordIdError` | `CostTransferRecordIdError` | Id opaco de transferencia vacío o inválido |
| `CostAdjustmentClosedPeriodError` | `ClosedPeriodError` | Ajuste dentro de un período cerrado |
| `CostAdjustmentZeroStockError` | `CostAdjustmentError` | Ajuste de promedio ponderado con stock cero |
| `CostAdjustmentNegativeCostError` | `CostAdjustmentError` | Ajuste dejaría costo total negativo |
| `CostAdjustmentTargetRequiredError` | `CostAdjustmentError` | Ajuste FIFO sin `targetEntryId` |
| `CostAdjustmentTargetNotFoundError` | `CostAdjustmentError` | Capa objetivo inexistente o sin remanente |
| `CostAdjustmentNegativeLayerCostError` | `CostAdjustmentError` | Ajuste dejaría la capa negativa |
| `CostAdjustmentCurrencyMismatchError` | `CostAdjustmentError` | Moneda del ajuste distinta a la del estado/capa |
| `InvalidCostAdjustmentSourceError` | `CostAdjustmentError` | `source` ausente o que no es `SourceReference` |
| `IdempotencyKeyConflictError` | `IdempotencyError` | `IDEMPOTENCY_KEY_CONFLICT`: misma clave, otro fingerprint |
| `IdempotencyInProgressError` | `IdempotencyError` | `IDEMPOTENCY_IN_PROGRESS`: clave reclamada sin completar |
| `IdempotencyRecordIncompleteError` | `IdempotencyError` | `IDEMPOTENCY_RECORD_INCOMPLETE`: replay sin resultado válido |
| `InvalidIdempotencyKeyError` | `IdempotencyError` | `INVALID_IDEMPOTENCY_KEY`: clave ausente o vacía |
| `InvalidOutboxPayloadError` | `OutboxError` | `INVALID_OUTBOX_PAYLOAD`: payload o versión inválidos |
| `InvalidOutboxRequestError` | `OutboxError` | `INVALID_OUTBOX_REQUEST`: sobre del mensaje inválido |
| `OutboxDuplicateMessageError` | `OutboxError` | `OUTBOX_DUPLICATE_MESSAGE`: mensaje duplicado en outbox |
| `InvalidValuationScopeError` | `ValuationPostgresError` | Cambio de empresa en transacción anidada |
| `ValuationTransactionModeError` | `ValuationPostgresError` | Escritura dentro de snapshot de solo lectura o viceversa |
| `InvalidValuationRowError` | `ValuationPostgresError` | Fila/estado persistido inesperado |
| `InvalidStoredValueError` / `StoredValueOutOfRangeError` | `ValuationPostgresError` | Valor persistido mal formado o fuera de `BIGINT` |
| `ValuationMigrationError` | runner de migraciones | `MIGRATION_CHECKSUM_MISMATCH`, `MIGRATION_MISSING`, `MIGRATION_INVALID_FILE`, `MIGRATION_MISSING_UP`, `MIGRATION_MISSING_DOWN` |

No hay nombres nuevos de `CostingApplicationError` en T7.6: los comandos nuevos reutilizan
`SourceReferenceConflictError`, `CostStateNotFoundError`, `MissingFunctionalCurrencyError`,
`InvalidCostingCommandError`, `InvalidCostingQueryError`, `IdempotencyKeyConflictError` e
`IdempotencyRecordIncompleteError`. Los rechazos transaccionales (validaciones de entidades,
cronología, stock, target FIFO, período cerrado, idempotencia y outbox) revierten la UoW completa:
no dejan estado, clave idempotente ni mensaje de outbox a medias. Los errores SQL de RLS/constraints
no mapeados (por ejemplo `42501`, `23503`) se propagan con el código de `pg`.

## 6. Outbox v1: temas, payloads y relación con Contabilidad

Cada creación efectiva de una venta, salida no-venta, transferencia o devolución de cliente encola
en la **misma transacción** del hecho un mensaje de `valuation.outbox_message` con
`producer: "valuation"`, `companyId` del `CompanyScope`, `aggregateId` igual al id del registro y
`payloadVersion: 1`. Un replay por origen o clave idempotente no emite un segundo mensaje.

| `topic` | Disparador / `purpose` | `messageId` / `idempotencyKey` | `payload` (además de `payloadVersion: 1`) |
| --- | --- | --- | --- |
| `valuation.cost-of-sale-recorded` | `recordIssue` | `cost-of-sale:<costOfSaleRecordId>` / `cost-of-sale:<costOfSaleRecordId>:recorded` | `{ costOfSaleRecordId, articleId, warehouseId, source, quantity, cost, method, occurredAt }` |
| `valuation.cost-loss-recorded` | `recordLoss` (`purpose: "loss"`) | `cost-outflow:<recordId>` / `cost-outflow:<recordId>:recorded` | `{ recordId, purpose, articleId, warehouseId, source, quantity, cost, method, occurredAt }` (sin `targetEntryId`) |
| `valuation.cost-service-consumption-recorded` | `recordServiceConsumption` (`purpose: "service-consumption"`) | `cost-outflow:<recordId>` / `cost-outflow:<recordId>:recorded` | igual al anterior con `purpose: "service-consumption"` |
| `valuation.purchase-return-cost-recorded` | `recordPurchaseReturn` (`purpose: "purchase-return"`) | `cost-outflow:<recordId>` / `cost-outflow:<recordId>:recorded` | `{ recordId, purpose, articleId, warehouseId, source, quantity, cost, method, targetEntryId?, occurredAt }`; `targetEntryId` solo está presente si el comando lo recibió |
| `valuation.cost-transferred-recorded` | `recordTransfer` | `cost-transfer:<recordId>` / `cost-transfer:<recordId>:recorded` | `{ recordId, articleId, originWarehouseId, destinationWarehouseId, source, quantity, cost, originMethod, destinationMethod, occurredAt }` |
| `valuation.customer-return-cost-recorded` | `recordCustomerReturn` | `customer-return:<entryId>` / `customer-return:<entryId>:recorded` | `{ entryId, articleId, warehouseId, source, quantity, cost, occurredAt }`; `cost` es el costo funcional (`functionalMoney`) |

- En todos los temas `source` es `{ kind, referenceId }`, `cost` es `MoneyJSON` en moneda funcional,
  `aggregateId` es el id del registro/entrada y el payload no incluye `companyId` de negocio ni
  capas consumidas. El tema de cliente no incluye tasa de cambio ni `documentMoney`.
- En memoria el mensaje queda en `store.listOutboxMessages(scope)` con estado `pending`. En
  PostgreSQL queda en `valuation.outbox_message` con estado inicial `pending`; la tabla
  `valuation.outbox_delivery` y el lease/entrega son del coordinador del host
  (`docs/outbox-inbox.md`). Valuation no crea filas en `outbox_delivery`.
- El host debe consumir con idempotencia por `messageId.idempotencyKey` y pedir el asiento a
  Contabilidad usando los IDs opacos y el `cost` del payload que corresponda. Solo el tema
  `valuation.cost-of-sale-recorded` y `costOfSales` representan venta/COGS; Valuation no crea
  asientos ni guarda saldo contable (D13).

## 7. Provisión de base, migraciones y roles

1. **Base y schema:** crear una base PostgreSQL y ejecutar las migraciones del paquete. El runner
   incluido toma un pool administrativo (o de migración) y aplica `0001_init`,
   `0002_idempotency_outbox`, `0003_adjustment_source` y `0004_outflows_transfers` en orden, con
   checksum y lock consultivo:

   ```ts
   import { runValuationMigrations } from "@pazos-dev/valuation-postgres";
   import { Pool } from "pg";

   // adminConnectionString lo aporta el host con un usuario habilitado para migrar.
   const admin = new Pool({ connectionString: adminConnectionString });
   const { applied } = await runValuationMigrations(admin, { appliedBy: "deploy" });
   await admin.end();
   ```

   Las migraciones crean el schema `valuation`; `0002` intenta crear el rol
   `erp_outbox_coordinator` si no existe (para la política de outbox). Si el usuario de migración no
   puede crear roles, el host debe crear antes ese rol con `nologin nosuperuser nocreatedb
   nocreaterole nobypassrls` o aplicar la migración con un usuario que pueda hacerlo. `0003` agrega
   `source_kind`/`source_reference_id` a `cost_adjustments`, backfillea las filas existentes como
   `manual` con el id del ajuste y agrega la unicidad por empresa y los checks de origen; durante el
   backfill deshabilita RLS de forma transaccional y la vuelve a habilitar/forzar. `0004` crea
   `cost_outflow_records`, `cost_outflow_consumptions`, `cost_transfer_records` y
   `cost_transfer_consumptions` con PK/unique/FK compuestas, checks, índices y RLS forzada; agrega
   unicidad `(company_id, source_kind, source_reference_id)` en `cost_outflow_records` y
   `cost_transfer_records`, deja `target_entry_id` sin FK (igual que ajustes) y **quita
   `cost_layers_entry_fk`** para permitir capas FIFO creadas por transferencias con `entry_id`
   sintético `<transferId>:<index>`. `0004.down` borra las cuatro tablas y restaura
   `cost_layers_entry_fk`; revertir con capas de transferencia existentes puede fallar porque sus
   `entry_id` no están en `cost_entries`.

2. **Rol de aplicación:** crear un rol de login sin privilegios de owner ni `BYPASSRLS` y otorgarle
   los permisos DML que use el host (en tests: `USAGE` sobre `valuation` y `SELECT, INSERT, UPDATE,
   DELETE` sobre todas las tablas de aplicación):

   ```sql
   CREATE ROLE valuation_app LOGIN PASSWORD '...'
     NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
   GRANT USAGE ON SCHEMA valuation TO valuation_app;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA valuation TO valuation_app;
   ```

   Las tablas tienen RLS `ENABLE` + `FORCE`; el adaptador fija `app.company_id` por transacción. Si
   el host accede por SQL fuera de `PgValuationDb`, debe abrir una transacción y ejecutar
   `select set_config('app.company_id', $1, true)` con la empresa autorizada antes de consultar o
   escribir.

3. **Coordinador de outbox (opcional según el host):** el rol `erp_outbox_coordinator` creado por
   `0002` tiene `USAGE` sobre el schema y `SELECT, INSERT, UPDATE` sobre `outbox_message` y
   `outbox_delivery`, con una política permisiva sobre esas dos tablas para procesar todas las
   empresas sin `BYPASSRLS`. El host crea su propio usuario/proceso coordinador y le otorga (o lo
   hace miembro de) ese rol según su modelo de roles; Valuation no incluye ese worker.

4. **Cierre del adaptador:** usar `PgValuationDb.connect(url)` para un pool propio y cerrarlo con
   `close()`, o `fromPool`/`fromSession` con un pool/sesión del host sin cerrarlo desde el adaptador.
