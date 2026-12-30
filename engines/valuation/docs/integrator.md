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

`store.listOutboxMessages(scope)` permite inspeccionar en memoria los mensajes encolados por
`recordIssue`; en PostgreSQL los mensajes quedan en `valuation.outbox_message` para el coordinador
del host.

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
  `{ articleId, warehouseId, source, quantity, occurredAt, idempotencyKey? }`.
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
  `CostEntryDto` / `CostOfSaleRecordDto` / `CostAdjustmentDto`.
- **Consultas**:
  `unitCost({ articleId, warehouseId })` → `UnitCostDto | null`
  `{ articleId, warehouseId, method, quantity, value, unitCost }`;
  `inventoryValue({ articleId?, warehouseId? })` → `{ items: UnitCostDto[], totalValue }`;
  `costOfSales({ from, to })` → `{ from, to, records: CostOfSaleRecordDto[], total }`;
  `costLayers({ articleId, warehouseId })` → `CostLayerDto[]` (vacío en promedio ponderado);
  `costAdjustments({ articleId?, warehouseId? })` → `CostAdjustmentDto[]` ordenados por
  `occurredAt` e `id`.
- **`CostOfSaleRecordDto`**: `{ id, articleId, warehouseId, source, quantity, cost, method,
  consumedLayers: { layerId, quantity, cost }[], occurredAt, recordedAt }`.

## 4. Tabla de errores para el host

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

Los rechazos transaccionales (validaciones de entidades, cronología, stock, período cerrado,
idempotencia y outbox) revierten la UoW completa: no dejan estado, clave idempotente ni mensaje de
outbox a medias. Los errores SQL de RLS/constraints no mapeados (por ejemplo `42501`, `23503`) se
propagan con el código de `pg`.

## 5. Consumo del evento DV5 y relación con Contabilidad

Al crear una salida nueva (`status: "created"`), `recordIssue` encola en la **misma transacción** el
mensaje de outbox:

| Campo | Valor |
| --- | --- |
| `producer` | `"valuation"` |
| `messageId` | `"cost-of-sale:<costOfSaleRecordId>"` |
| `topic` | `"valuation.cost-of-sale-recorded"` |
| `companyId` | Empresa del `CompanyScope` |
| `aggregateId` | `costOfSaleRecordId` |
| `idempotencyKey` | `"cost-of-sale:<costOfSaleRecordId>:recorded"` |
| `payloadVersion` | `1` |
| `payload` | `{ payloadVersion: 1, costOfSaleRecordId, articleId, warehouseId, source: { kind, referenceId }, quantity, cost: MoneyJSON, method, occurredAt }` |

- El payload no incluye `companyId` de negocio ni capas consumidas; el `cost` es el costo de ventas
  en moneda funcional y `method` es el método aplicado (`weighted-average` o `fifo`).
- En memoria el mensaje queda en `store.listOutboxMessages(scope)` con estado `pending`. En
  PostgreSQL queda en `valuation.outbox_message` con estado inicial `pending`; la tabla
  `valuation.outbox_delivery` y el lease/entrega son del coordinador del host
  (`docs/outbox-inbox.md`). Valuation no crea filas en `outbox_delivery`.
- Replays por origen o por clave idempotente no emiten un segundo mensaje. El host debe consumir el
  mensaje con idempotencia por `messageId.idempotencyKey` y pedir el asiento a Contabilidad usando el
  `cost` y los ids opacos del payload (D13: Valuation no crea asientos ni guarda saldo contable).

## 6. Provisión de base, migraciones y roles

1. **Base y schema:** crear una base PostgreSQL y ejecutar las migraciones del paquete. El runner
   incluido toma un pool administrativo (o de migración) y aplica `0001_init`,
   `0002_idempotency_outbox` y `0003_adjustment_source` en orden, con checksum y lock consultivo:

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
   backfill deshabilita RLS de forma transaccional y la vuelve a habilitar/forzar.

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
