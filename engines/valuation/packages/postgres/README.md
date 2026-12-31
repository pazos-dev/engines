# @pazos-dev/valuation-postgres

Adaptador PostgreSQL del motor de valoración y costos Valuation: schema `valuation` con migraciones
versionadas `0001_init`, `0002_idempotency_outbox`, `0003_adjustment_source` y
`0004_outflows_transfers`, RLS forzada por empresa y persistencia de configuración, estados de
costo, capas FIFO, entradas, costo de ventas, salidas no-venta, transferencias, ajustes con origen
durable, períodos cerrados, idempotencia y outbox. Implementa los puertos de
`@pazos-dev/valuation-core`, incluido `ConfigurationLock` y `CostingUnitOfWork.runReadOnly`.

- Dependencias de runtime: `@pazos-dev/valuation-core`, `@pazos-dev/money` (kernel monetario y
  decimal directo del adaptador) y `pg` 8.23.1.
- No incluye coordinador de outbox, workers, consumidores, inbox, broker ni integraciones con otros
  motores; esa coordinación es del host (`docs/outbox-inbox.md`).

## Exportaciones

La raíz exporta únicamente (fijado por `tests/public-api.test.mjs`, siete claves):

- **`PgValuationDb`** — fachada que implementa `CostingUnitOfWork` y administra la sesión/tx.
- **`PgSession`** — sesión transaccional sobre un pool (`transaction(scope, work)`,
  `readOnlyTransaction(scope, work)`, `inTransaction`), reutilizable por el host.
- **`loadValuationMigrations`**, **`runValuationMigrations`**, **`rollbackLastValuationMigration`**
  y el tipo `ValuationMigration` — runner de migraciones.
- **`ValuationMigrationError`**, **`ValuationPostgresError`** — errores propios.

## Schema y tablas

Schema `valuation`; todas las tablas de negocio tienen `company_id text not null`, claves
primarias/únicas/FK compuestas por empresa, checks de cantidades/importes/estados y RLS `ENABLE` +
`FORCE` con la política `tenant_isolation`:

- `method_configs` (configuración empresa/depósito, método `weighted-average` | `fifo`, `recorded_at`,
  secuencia).
- `settings` (moneda funcional por empresa: código y escala).
- `weighted_average_states` (estado por empresa/artículo/depósito: cantidad decimal en texto, costo
  total en unidades menores `BIGINT`, moneda).
- `cost_entries` (entrada inmutable con importe de documento y funcional en unidades menores,
  columnas de `ExchangeRate` congelado, `unit_cost` decimal en texto, origen único por
  `(company_id, source_kind, source_reference_id)`).
- `cost_layers` (capas FIFO con cantidad/restante en texto, costo restante en unidades menores,
  secuencia y empresa/artículo/depósito). Las capas creadas desde entradas usan el id de la entrada;
  las creadas por una transferencia FIFO usan `entry_id` sintético `<transferId>:<index>` y **no**
  tienen fila en `cost_entries` (la migración `0004` quita `cost_layers_entry_fk` para permitirlo).
- `cost_of_sale_records` (costo de ventas con origen único por empresa, método y moneda) y
  `cost_of_sale_layer_consumptions` (tramos consumidos por registro con FK compuesta y unicidad por
  capa).
- `cost_outflow_records` (salida no-venta inmutable: `purpose` `loss` | `service-consumption` |
  `purchase-return`, artículo/depósito, origen único por `(company_id, source_kind,
  source_reference_id)`, cantidad, costo en unidades menores, moneda, `method`, `target_entry_id`
  opcional con check de que solo `purchase-return` lo lleva, `occurred_at`/`recorded_at`; check de
  `source_kind` y de texto; índices `cost_outflow_records_period_idx (company_id, purpose,
  occurred_at asc, id collate "C" asc)` y `cost_outflow_records_movement_idx (company_id,
  article_id, warehouse_id, occurred_at)`). `target_entry_id` no tiene FK, consistente con
  `cost_adjustments`.
- `cost_outflow_consumptions` (tramos FIFO consumidos por una salida: PK `(company_id,
  cost_outflow_record_id, sequence)`, unique `(company_id, cost_outflow_record_id, layer_id)`, FK
  compuesta `(company_id, cost_outflow_record_id)` a `cost_outflow_records`, checks de
  cantidad/importe/texto/secuencia).
- `cost_transfer_records` (transferencia inmutable entre depósitos: `origin_warehouse_id` y
  `destination_warehouse_id` con check de distintos, origen único por `(company_id, source_kind,
  source_reference_id)`, `origin_method`/`destination_method`, cantidad, costo, moneda,
  `occurred_at`/`recorded_at`; checks de `source_kind`, métodos y texto; índices
  `cost_transfer_records_period_idx (company_id, occurred_at asc, id collate "C" asc)`,
  `cost_transfer_records_origin_idx (company_id, article_id, origin_warehouse_id, occurred_at)` y
  `cost_transfer_records_destination_idx (company_id, article_id, destination_warehouse_id,
  occurred_at)`).
- `cost_transfer_consumptions` (tramos consumidos del origen FIFO: PK `(company_id,
  cost_transfer_record_id, sequence)`, unique `(company_id, cost_transfer_record_id, layer_id)`, FK
  compuesta al registro de transferencia, checks de cantidad/importe/texto/secuencia).
- `cost_adjustments` (ajuste append-only con importe firmado no nulo, motivo, fecha,
  `target_entry_id` opcional sin FK y origen durable `source_kind`/`source_reference_id` único por
  `(company_id, source_kind, source_reference_id)` con check de `kind` agregado por `0003`).
- `closed_periods` (ventana `starts_at < ends_at` y `closed_at`).
- `idempotency_keys` (clave por `(company_id, scope, operation, key)`, fingerprint, estado
  `in_progress` | `completed`, `operation_id`/`claim_id` UUID, `result_ref`, `result` JSONB y
  `expires_at` por defecto a 30 días).
- `outbox_message` (PK `(company_id, producer, id)`, único `(company_id, topic, idempotency_key)`,
  payload JSONB con `payloadVersion` positivo, estado `pending` | `processing` | `done` | `failed`) y
  `outbox_delivery` (PK `(company_id, producer, message_id, consumer)`, FK compuesta al mensaje,
  intentos, lease `locked_by`/`locked_until`, `claim_id`, `last_error`).

El libro de versiones vive en `valuation.schema_migrations`. Las cuatro tablas nuevas de `0004`
(`cost_outflow_records`, `cost_outflow_consumptions`, `cost_transfer_records`,
`cost_transfer_consumptions`) tienen además RLS `ENABLE` + `FORCE` y la misma política
`tenant_isolation` que el resto.

Los importes se persisten como `BIGINT` de unidades menores más código/escala de moneda; las
cantidades y costos unitarios como texto decimal canónico (escala máxima 12 en cantidades y tasas);
los instantes como `timestamptz`.

## Migraciones

Los archivos viven en `migrations/` y siguen `NNNN_<nombre>.{up,down}.sql` con versión de cuatro
dígitos y nombre en minúsculas (`0001_init.{up,down}.sql`,
`0002_idempotency_outbox.{up,down}.sql`, `0003_adjustment_source.{up,down}.sql`,
`0004_outflows_transfers.{up,down}.sql`). El `up` es obligatorio; el `down` se usa para rollback de
desarrollo/tests.

- `loadValuationMigrations(directory?)` lee el directorio (por defecto el del paquete), ordena por
  versión y calcula el checksum SHA-256 del contenido del `up`. Archivos con nombre inválido o sin
  `up` fallan con `ValuationMigrationError` (`MIGRATION_INVALID_FILE`, `MIGRATION_MISSING_UP`).
- `runValuationMigrations(pool, { appliedBy? })` toma un lock consultivo
  (`pg_advisory_lock(hashtextextended('valuation.schema_migrations', 0))`), crea el schema y el
  libro si faltan, verifica que toda migración aplicada exista y conserve su checksum
  (`MIGRATION_MISSING`, `MIGRATION_CHECKSUM_MISMATCH`), y aplica cada pendiente en su propia
  transacción junto con la fila del libro. Devuelve `{ applied: readonly string[] }` con las
  versiones nuevas. Dos runners concurrentes no duplican migraciones.
- `rollbackLastValuationMigration(pool)` revierte la última versión aplicada ejecutando su `down` y
  borrando su fila; devuelve la versión o `null` si no hay libro/filas. Si falta el `down` o la
  migración en el repo falla con `MIGRATION_MISSING_DOWN`/`MIGRATION_MISSING`. No usa `DROP SCHEMA`:
  `0001 down` elimina solo las tablas de negocio y conserva schema y libro; `0002 down` elimina solo
  `outbox_delivery`, `outbox_message`, `idempotency_keys` y revoca el usage del coordinador, sin
  borrar el rol ni las tablas de 0001; `0003 down` quita las constraints y columnas de origen de
  `cost_adjustments`; `0004 down` borra las cuatro tablas de salidas/transferencias y restaura
  `cost_layers_entry_fk` (puede fallar si quedan capas creadas por transferencias cuyo `entry_id`
  sintético `<transferId>:<index>` no existe en `cost_entries`).
- `0003_adjustment_source` agrega `source_kind`/`source_reference_id` a `cost_adjustments`,
  backfillea las filas existentes con `manual` y el id del ajuste (deshabilitando RLS solo dentro de
  la transacción de migración y volviendo a habilitarla/forzarla), y agrega los checks de `kind` y
  texto no vacío más la unicidad por empresa.
- `0004_outflows_transfers` quita `cost_layers_entry_fk` (para las capas con `entry_id` sintético de
  transferencias FIFO), crea `cost_outflow_records`, `cost_outflow_consumptions`,
  `cost_transfer_records` y `cost_transfer_consumptions` con PK/unique/FK compuestas, checks,
  índices y RLS forzada. `target_entry_id` de salidas queda sin FK (igual que ajustes). Su `down`
  borra esas tablas y restaura la FK; revertir con capas de transferencia presentes puede fallar.

Los `down` son de desarrollo/tests; el runner no está pensado como herramienta de migración
productiva con downtime cero. El host decide cuándo invocar `runValuationMigrations` o aplicar los
`.sql` con su propia herramienta, respetando el orden y el checksum. En particular, `0004.down`
solo es seguro si no hay capas creadas por transferencias FIFO (sus `entry_id` sintéticos no están
en `cost_entries` y la restauración de `cost_layers_entry_fk` fallaría).

## RLS y roles

- Todas las tablas de negocio, incluidas las cuatro tablas nuevas de `0004`
  (`cost_outflow_records`, `cost_outflow_consumptions`, `cost_transfer_records`,
  `cost_transfer_consumptions`), tienen `ENABLE ROW LEVEL SECURITY` y `FORCE ROW LEVEL SECURITY`. La
  política `tenant_isolation` aplica `USING (company_id = current_setting('app.company_id', true))`
  y el mismo `WITH CHECK` a todas las operaciones.
- `PgSession.transaction` abre una transacción, fija `app.company_id` con
  `set_config('app.company_id', $1, true)` (transacción-local) antes de ejecutar el trabajo y libera
  la conexión al hacer commit o rollback. Sin contexto de empresa las lecturas devuelven cero filas,
  las escrituras se rechazan con error de permisos (`42501`) y los updates afectan cero filas; el
  pool reutilizado no conserva el ámbito anterior.
- El rol de aplicación lo provisiona el host o el bootstrap de tests: sin `BYPASSRLS`, sin ser owner
  de las tablas, con `USAGE` sobre el schema y DML sobre las tablas que corresponda. Los tests usan
  un rol `valuation_app_<hex>` por base temporal.
- La migración `0002` crea condicionalmente `erp_outbox_coordinator` (`nologin`, `nosuperuser`,
  `nocreatedb`, `nocreaterole`, `nobypassrls`) si no existe y le otorga `USAGE` sobre schema
  `valuation` y `SELECT, INSERT, UPDATE` sobre `outbox_message` y `outbox_delivery`. Sobre esas dos
  tablas existe además la política permisiva `outbox_coordinator TO erp_outbox_coordinator USING
  (true) WITH CHECK (true)`, porque el coordinador del host procesa todas las empresas; el rol no
  tiene `BYPASSRLS`. El host puede otorgar ese rol a su usuario/proceso coordinador según su modelo
  de roles.

## `PgValuationDb`

```ts
const db = PgValuationDb.connect(connectionString, { clock, idGenerator });
// o reutilizando recursos del host:
const db2 = PgValuationDb.fromPool(pool, { clock, idGenerator });
const session = new PgSession(pool);
const db3 = PgValuationDb.fromSession(session, { clock, idGenerator });
```

- `PgValuationDb.connect(config: PoolConfig | string, options?)` crea un pool propio que `close()`
  cierra. `fromPool(pool, options?)` y `fromSession(session, options?)` usan recursos del host y
  `close()` no los cierra (el host conserva su ciclo de vida).
- `options`: `clock?: Clock` (por defecto `new Date()`), `idGenerator?: IdGenerator` (por defecto
  `randomUUID()`).
- `run(scope, work)` (y el alias `unitOfWork.run`) ejecuta `work(tx)` dentro de una transacción con
  `app.company_id` fijado al `CompanyScope`; el `tx: CostingTransaction` expone repositorios ya
  acotados a la empresa y transacción (`ledger` incluye `entries`, `costOfSales`, `outflows`,
  `transfers` y `adjustments`), reloj, generador, idempotencia, outbox, `closedPeriods` y
  `configurationLock`.
- `runReadOnly(scope, work)` (y `unitOfWork.runReadOnly`) abre una transacción
  `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` con `app.company_id` local y entrega el mismo
  `CostingTransaction` con `readOnly: true`; es la instantánea consistente que usan las consultas vía
  `runWithReadSnapshot`.
- **Anidamiento y empresa:** el contexto transaccional vive por `Pool` en un `AsyncLocalStorage`. Una
  transacción anidada con la misma empresa se une a la transacción exterior (no abre otra conexión);
  una anidada con otra empresa falla con `InvalidValuationScopeError`. Abrir un `run` de escritura
  dentro de una instantánea de solo lectura, o un `runReadOnly` dentro de una transacción de
  escritura, falla con `ValuationTransactionModeError`. Una vez terminada la transacción, el cliente
  se libera; si el `rollback` falla, la conexión se descarta con `client.release(error)` en vez de
  volver al pool.
- `close()` es idempotente y solo cierra el pool si lo creó `connect`.

Las consultas y comandos del core se usan tal cual pasando `db.unitOfWork` y un `CompanyScope` (ver
[guía de integración](../../docs/integrator.md)).

## Idempotencia y outbox

- **Idempotencia (`valuation.idempotency_keys`):** `claim` inserta con `ON CONFLICT DO NOTHING` en
  la transacción del efecto; si la clave existe, bloquea la fila con `FOR UPDATE` y resuelve por
  fingerprint: mismo fingerprint y `completed` devuelve `replayed` con el resultado guardado; mismo
  fingerprint e `in_progress` falla con `IdempotencyInProgressError`; fingerprint distinto falla con
  `IdempotencyKeyConflictError` (`IDEMPOTENCY_KEY_CONFLICT`). `complete` actualiza solo si
  `claim_id` coincide y el estado es `in_progress`; si no, el core falla con
  `IdempotencyRecordIncompleteError`. Un rollback descarta la clave junto con el efecto. La columna
  `expires_at` vence por defecto a los 30 días, pero no hay purge automático; la retención es del
  host.
- **Origen durable:** `cost_adjustments`, `cost_entries`, `cost_of_sale_records`,
  `cost_outflow_records` y `cost_transfer_records` tienen unicidad por
  `(company_id, source_kind, source_reference_id)`. Un replay con la misma `source` en el mismo tipo
  de registro devuelve `alreadyRecorded` aunque la clave idempotente se haya purgado y un payload
  distinto falla con `SourceReferenceConflictError`; la inserción condicional
  (`on conflict ... do nothing`) evita duplicados concurrentes.
- **Outbox (`valuation.outbox_message`):** `enqueue` valida sobre el mensaje (campos de texto no
  vacíos, `companyId` igual al de la transacción, `payloadVersion` entero positivo igual al del
  payload JSON) y lo inserta en estado `pending` en la misma transacción del hecho. Un conflicto de
  unicidad (`23505`, por PK o por `(company_id, topic, idempotency_key)`) se traduce a
  `OutboxDuplicateMessageError` (`OUTBOX_DUPLICATE_MESSAGE`) y revierte la UoW completa. El productor
  Valuation no crea rutas ni filas en `outbox_delivery`: el coordinador del host las administra
  (`docs/outbox-inbox.md`).
- Outbox v1 por propósito en la misma transacción del hecho:
  `recordIssue` → `valuation.cost-of-sale-recorded`; `recordLoss` →
  `valuation.cost-loss-recorded`; `recordServiceConsumption` →
  `valuation.cost-service-consumption-recorded`; `recordPurchaseReturn` →
  `valuation.purchase-return-cost-recorded`; `recordTransfer` →
  `valuation.cost-transferred-recorded`; `recordCustomerReturn` →
  `valuation.customer-return-cost-recorded`. Todos llevan `payloadVersion: 1`; los detalles de
  payload están en la [guía de integración](../../docs/integrator.md#6-outbox-v1-temas-payloads-y-relación-con-contabilidad).
  Un replay no vuelve a encolarlos y una falla de outbox (por ejemplo `OutboxDuplicateMessageError`)
  revierte la UoW completa, incluido el estado, el registro y la clave idempotente.

## Concurrencia y persistencia

El adaptador usa locks consultivos transaccionales con `pg_advisory_xact_lock(hashtextextended(key,
0))` y reutiliza el lock dentro de la misma transacción (`heldLocks`):

- **Configuración** `valuation:config` + `companyId` con namespace de dos enteros
  (`pg_advisory_xact_lock_shared`/`pg_advisory_xact_lock`): `acquireShared` serializa los comandos
  que resuelven método/configuración (`recordEntry`, `recordTransfer`, `recordCustomerReturn`)
  contra cambios de configuración y es reentrante; `acquireExclusive`
  (`setMethodConfig`/`setFunctionalCurrency`) serializa cambios entre sí y espera a los holders
  compartidos. En una misma transacción se puede subir de compartido a exclusivo sin deadlock. El
  orden de toma es configuración → par/origen; los locks de par no serializan artículos distintos.
- **Par costo** `["valuation:pair", companyId, articleId, warehouseId]`: serializa cronología,
  lectura-modificación de estado y consumo de capas/ajustes del mismo artículo y depósito; pares
  distintos no se bloquean entre sí. Se toma al buscar/guardar estados, al calcular
  `lastMovementAt` (entradas, costo de ventas, salidas no-venta y transferencias en origen/destino;
  los ajustes quedan excluidos), al insertar entradas, ventas, salidas no-venta, transferencias y
  ajustes. Una
  transferencia toma los dos pares (origen y destino) en orden determinista por `warehouseId`, tanto
  al leer/guardar estados como al insertar el registro, de modo que transferencias opuestas no
  forman deadlock; los tests de concurrencia lo verifican con `cost_transfer_records` y la suma de
  cantidades/costos.
- **Origen** `["valuation:source", companyId, sourceKind, sourceReferenceId]`: un reintento
  concurrente de la misma fuente espera al primero y ve el registro guardado antes de consumir
  estado; también se toma en las búsquedas por fuente de entradas, ventas, salidas no-venta,
  transferencias y ajustes.

Las lecturas usan `runReadOnly` (`REPEATABLE READ READ ONLY`), por lo que una consulta como
`inventoryValue` ve una instantánea consistente aunque haya cambios concurrentes. La persistencia FIFO
es por diff: en `save`, `costing-states.ts` inserta solo las capas nuevas, actualiza solo las filas
cuyos valores cambiaron y borra solo las ausentes, sin reescribir el resto.

Benchmark reproducible ([`benchmarks/fifo-2026-12-30.md`](benchmarks/fifo-2026-12-30.md), script
[`scripts/bench-fifo.mjs`](scripts/bench-fifo.mjs), una corrida sin umbrales):

| Capas | Seed (ms) | Salida de 1 unidad (ms) | Filas actualizadas | Filas insertadas | Filas borradas |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1000 | 223.69 | 135.02 | 1 | 0 | 0 |
| 10000 | 13983.62 | 606.58 | 1 | 0 | 0 |

Los tests reales cubren dos entradas simultáneas con cronología consistente, dos salidas que compiten
por las últimas unidades (un ganador y nunca stock negativo, incluida la carrera venta vs salida
no-venta), fuente duplicada concurrente con un solo efecto y una sola fila de outbox (entradas,
ventas, salidas, transferencias y devoluciones de cliente), transferencias opuestas sin deadlock,
transferencia concurrente con cambio de método/carga en origen, misma clave idempotente con
replay/conflicto, locks de configuración y snapshot de lectura. La persistencia FIFO por diff
inserta las capas nuevas de una transferencia sin reescribir las existentes, con `entry_id`
sintético y sin FK a `cost_entries`.

## Errores y mapeo

- Los errores de dominio y aplicación del core (por ejemplo `RetroactiveMovementDateError`,
  `InsufficientWeightedAverageQuantityError`, `InsufficientFifoEntryQuantityError`,
  `SameCostTransferWarehouseError`, `UnorderedFifoCostLayersError`,
  `InvalidCostAdjustmentSourceError`, `InvalidCostOutflowPurposeError`,
  `CostOutflowConsumedLayersMismatchError`, `SourceReferenceConflictError`,
  `IdempotencyKeyConflictError`, `OutboxDuplicateMessageError`) pasan sin reescritura cuando la capa
  de aplicación los lanza. `0004` no agrega errores propios del adaptador PostgreSQL.
- `ValuationPostgresError` (raíz de errores del adaptador) con constructores nombrados:
  `InvalidValuationScopeError` (cambio de empresa en transacción anidada),
  `ValuationTransactionModeError` (cruce entre transacción de escritura y snapshot de solo lectura),
  `InvalidValuationRowError` (fila/estado inesperado al rehidratar), `InvalidStoredValueError` (valor
  almacenado mal formado), `StoredValueOutOfRangeError` (entero fuera del rango `BIGINT`). Conserva
  la causa cuando traduce errores de parseo del kernel.
- `ValuationMigrationError` con `code`: `MIGRATION_CHECKSUM_MISMATCH`, `MIGRATION_MISSING`,
  `MIGRATION_INVALID_FILE`, `MIGRATION_MISSING_UP`, `MIGRATION_MISSING_DOWN`.
- Los errores SQL de constraints/RLS no mapeados explícitamente (por ejemplo `42501` de permisos o
  `23503` de FK) se propagan como errores de `pg`; el único `23505` traducido es el duplicado de
  outbox. `claim`/`complete` de idempotencia traducen sus conflictos a `IdempotencyError`.

## Tests

Con construir el paquete alcanza para probar; los tests importan `dist/` y usan PostgreSQL real:

```bash
pnpm --filter @pazos-dev/valuation-core run build
pnpm --filter @pazos-dev/valuation-postgres run build
pnpm --filter @pazos-dev/valuation-postgres run test
```

`scripts/run-tests.mjs` levanta un cluster PostgreSQL descartable en el directorio temporal del
sistema con `initdb`/`pg_ctl`/`pg_isready` (requiere esos binarios en `PATH`) cuando
`VALUATION_TEST_DATABASE_URL` no está definido. Si la variable existe, se usa como **servidor
administrativo**: por cada corrida se crea una base temporal `valuation_test_<hex>` y un rol de
aplicación `valuation_app_<hex>` sin `BYPASSRLS`, y ambos se borran al terminar. La suite rechaza
`NODE_ENV=production` y cualquier base cuyo nombre no sea `valuation_test_<hex>`, prepara el schema
`valuation` desde cero en cada archivo con las migraciones del paquete y ejecuta `node --test
--test-concurrency=1` en serie porque dos archivos no pueden compartir el schema. La suite actual
tiene 54 tests: migraciones (desde cero, checksum, down/up, runner concurrente, backfill/constraints
de `0003` y schema/constraints/índices/RLS/restauración de FK de `0004`), paridad memoria/PostgreSQL
de DV1–DV5, salidas no-venta y transferencias (`parity-outflows.test.mjs`,
`parity-transfers.test.mjs`, incluida devolución de cliente DV3 y bloques exactos entre métodos),
concurrencia (`concurrency-outflows.test.mjs`: transferencias opuestas sin deadlock, últimas
unidades venta vs salida, misma fuente y locks de configuración), atomicidad
(`atomicity-outflows.test.mjs`: rollback de estado/registro/idempotencia al fallar outbox o stock),
RLS (`rls-outflows.test.mjs`: aislamiento por empresa, denegación sin contexto y FKs cruzadas), locks
de configuración, `runReadOnly`/snapshot de lectura, persistencia FIFO por diff, identidad durable
de ajustes, atomicidad/rollback base y aislamiento multiempresa.

## Qué no incluye

- Coordinador de outbox del host (claim con lease, reintentos, routing a `outbox_delivery`,
  marcado de estados), consumidores/inbox y broker.
- Provisión del rol de aplicación, membership del rol coordinador, backups, réplicas ni ejecución
  productiva de migraciones con ventana de mantenimiento.
- Clientes de Billing, Inventory, Contabilidad o cualquier otro motor; Valuation solo recibe ids
  opacos y snapshots desde el host.

El hub del motor, los contratos con otros motores y las limitaciones declaradas están en el
[README de Valuation](../../README.md); los pasos de integración, en la
[guía de integración](../../docs/integrator.md).
