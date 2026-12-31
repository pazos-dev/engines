# Valuation — motor de valoración y costos

Motor de valoración y costos multiempresa del ERP modular: separa el costo de compra de la valoración
del inventario y administra la configuración de método (promedio ponderado o FIFO), las capas y el
estado de costo, el costo de ventas y los ajustes append-only.

**Pertenece a Valuation:** la valoración de existencias por empresa/depósito/artículo, los métodos de
costo, las capas FIFO y el estado de promedio ponderado, las entradas y salidas de costo, las
referencias opacas de origen, los ajustes de costo y el costo de ventas como dato consultable.

**No pertenece a Valuation:** las cantidades físicas y los movimientos de stock (Inventory), los
precios de venta, compras o facturación (Billing), los asientos contables y saldos contables
(Contabilidad) ni los márgenes e informes (host/Reporting). Valuation tampoco maneja stock físico
propio.

La integración entre motores la coordina el host: cada motor se comunica por identificadores opacos y
snapshots, sin imports entre paquetes de motores distintos. El host traduce los hechos de Billing e
Inventory a comandos de Valuation y toma el costo de ventas (por consulta o por el evento de outbox
DV5) para pedir el asiento a Contabilidad.

El diseño consolidado, las specs y las decisiones aprobadas (DV1–DV5) viven en
[`odd/tasks/valuation.md`](odd/tasks/valuation.md).

## Estado actual (T7.5)

T7.1–T7.4 implementaron el motor completo: paquetes `@pazos-dev/valuation-core` y
`@pazos-dev/valuation-postgres`, dominio de costeo, aplicación CQRS con adaptador en memoria y
persistencia PostgreSQL con RLS, idempotencia y outbox. T7.5 cierra la documentación de métodos,
eventos y contratos sobre el código ya implementado. No hay features declaradas fuera de este
documento ni integraciones reales con otros motores dentro de Valuation.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/valuation-core` | `packages/core` | Núcleo embebible: dominio puro y aplicación CQRS, sin framework, I/O ni base de datos; incluye adaptador en memoria |
| `@pazos-dev/valuation-postgres` | `packages/postgres` | Adaptador PostgreSQL con schema `valuation`, migraciones versionadas, RLS, idempotencia, outbox y repositorios |

`@pazos-dev/valuation-core` depende de `@pazos-dev/money` (`Money` para importes y totales,
`Decimal`, `Currency` y `ExchangeRate` para costos unitarios, cantidades exactas y conversión).
`@pazos-dev/valuation-postgres` depende del core, de `@pazos-dev/money` y de `pg` (8.23.1).

## Modelo de dominio (DV1–DV5)

### DV1 · Método de costo y alcance

- La configuración de método es un snapshot inmutable via `setMethodConfig`:
  `weighted-average` o `fifo`. Sin `warehouseId` es el default de la empresa; con `warehouseId` es el
  override de ese depósito.
- `CostMethodResolver` resuelve el override del depósito si existe y, si no, el default de la empresa;
  dentro de cada alcance gana el snapshot más reciente por `recordedAt`. Si no hay configuración
  aplicable rige `weighted-average` como método por defecto (DV1): registrar configuración solo es
  necesario para cambiar el método o definir un override por depósito.
- Cambiar el método de un alcance que ya tiene stock en un estado existente se rechaza con
  `CostMethodConflictError`; si el estado no tiene stock, el siguiente ingreso crea el estado con el
  método nuevo. Los estados con stock no se reescriben ni migran capas.
- El estado de costo se identifica por empresa/depósito/artículo:
  - promedio ponderado: `WeightedAverageState` con `quantity` (`Decimal`) y `totalCost` (`Money`);
    el costo unitario se deriva y nunca se guarda;
  - FIFO: `FifoCostState` con capas inmutables `CostLayer` en orden de llegada; cada capa conserva
    `quantity`, `remainingQuantity`, `remainingCost`, `sequence` y su entrada de origen.
    `FifoCostState.create` exige secuencias estrictamente ascendentes y únicas (si no,
    `UnorderedFifoCostLayersError`) y `receive` asigna la secuencia de la última capa + 1 (empezando
    en 0).
- `CostEntry` es inmutable: cantidad positiva, importe de documento no negativo, moneda funcional de
  la empresa, `occurredAt`/`recordedAt` UTC y costo unitario derivado con `Decimal` a 12 decimales
  (`HALF_UP`). `SourceReference` es opaca (`kind`: `purchase` | `movement` | `manual` más
  `referenceId`); la identidad por origen es por empresa.
- Las empresas están aisladas: configuración, moneda, estados, idempotencia y outbox se separan por
  `CompanyScope`.

### DV2 · Stock negativo y fechas retroactivas

- Una salida que pide más cantidad que la disponible en promedio ponderado falla con
  `InsufficientWeightedAverageQuantityError`; en FIFO falla con `InsufficientFifoQuantityError`.
  Nunca se genera stock negativo ni una capa negativa.
- Una salida sin estado de costo falla con `CostStateNotFoundError`.
- Una entrada o salida con `occurredAt` anterior al último movimiento del mismo artículo/depósito
  falla con `RetroactiveMovementDateError`; no hay recálculo histórico. El último movimiento se
  calcula sobre entradas de costo y registros de costo de ventas (los ajustes no son movimientos y no
  participan de esa cronología).
- Reintentar la misma referencia de origen con el mismo payload devuelve el registro existente
  (`alreadyRecorded`); con un payload distinto falla con `SourceReferenceConflictError`. El reintento
  no duplica stock, capa, costo de ventas ni outbox.

### DV3 · Moneda funcional y cotización congelada

- `setFunctionalCurrency` fija una `Currency` por empresa. Si ya existen estados de costo en otra
  moneda, el cambio se rechaza con `FunctionalCurrencyConflictError`.
- Una entrada en la moneda funcional no lleva `ExchangeRate`; una entrada en moneda extranjera exige
  un `ExchangeRate` explícito de la moneda del documento a la moneda funcional. La conversión se
  calcula al registrar con `ExchangeRate.convert(..., "HALF_UP")` y la cotización queda congelada en
  el `CostEntry` y en la fila persistida.
- Faltantes o tasas mal orientadas fallan con `MissingCostEntryExchangeRateError` o
  `InvalidCostEntryExchangeRateError`.

### DV4 · Ajustes de costo append-only y período cerrado

- `CostAdjustment` es un evento inmutable con `source: SourceReference` obligatorio (identidad durable
  del hecho de negocio), importe `Money` no nulo (positivo o negativo), motivo no vacío,
  `occurredAt`/`recordedAt` y `targetEntryId` opcional. La fuente es única por empresa: un replay con
  la misma `source` devuelve `alreadyRecorded` aunque la clave idempotente ya no exista (purga/TTL), y
  la misma `source` con un payload distinto falla con `SourceReferenceConflictError`.
- `recordAdjustment` exige `idempotencyKey` explícita; el replay por clave devuelve el mismo ajuste y
  un payload distinto falla con `IdempotencyKeyConflictError` (`IDEMPOTENCY_KEY_CONFLICT`). La clave
  idempotente sigue siendo obligatoria en este comando (en `recordEntry` y `recordIssue` es opcional).
- Un ajuste nunca edita un costo ya registrado: se aplica al estado vigente en la misma unidad de
  trabajo y queda en el historial de ajustes. En promedio ponderado exige stock positivo y que el
  total no quede negativo; en FIFO exige `targetEntryId` apuntando a una capa con cantidad remanente
  y que la capa no quede negativa. La moneda debe coincidir con la del estado/capa.
- `ClosedPeriod` define una ventana `[startsAt, endsAt)` UTC. Un ajuste cuyo `occurredAt` cae dentro
  de un período cerrado se rechaza con `CostAdjustmentClosedPeriodError`. Los períodos cerrados se
  registran con `CostingCommands.closePeriod` (`ClosePeriodDto` → `ClosedPeriodDto`), que los persiste
  vía el puerto `tx.closedPeriods`; no hay consulta pública que los liste (ver
  [Límites](#limitaciones-y-deuda-declarada)).

### DV5 · Costo de ventas por consulta y outbox versionado

- `recordIssue` valida y consume el estado del depósito/artículo, crea un `CostOfSaleRecord`
  inmutable con cantidad, costo total en moneda funcional, método y capas consumidas (solo FIFO), y
  guarda el nuevo estado en la misma unidad de trabajo.
- El costo de ventas se consulta por período/empresa con `CostingQueries.costOfSales({ from, to })`;
  la ventana es `[from, to)` sobre `occurredAt`, ordenada por `occurredAt` y `id`, con total en
  moneda funcional.
- En la creación efectiva de una salida, `recordIssue` encola en el outbox de la **misma unidad de
  trabajo** el mensaje `valuation.cost-of-sale-recorded` con `payloadVersion: 1` (detalle en
  [Contratos con Billing, Inventory, Contabilidad y host](#contratos-con-billing-inventory-contabilidad-y-host)).
  Un replay por origen o clave no encola un segundo mensaje.
- Valuation no crea asientos ni guarda un saldo contable duplicado (D13): expone el dato para que el
  host pida el asiento a Contabilidad.

## Fórmulas y ejemplo de aceptación

Todas las magnitudes exactas usan `Decimal` de `@pazos-dev/money`; los importes usan `Money` en
unidades menores de la moneda funcional.

### Promedio ponderado

- Ingreso: `quantity += entry.quantity`, `totalCost += entry.functionalMoney`.
- Costo unitario derivado: `totalCost / quantity` con precisión 12 y redondeo `HALF_UP`.
- Salida total (se consume todo el stock): costo = `totalCost`; el estado queda en cantidad 0 y costo
  0.
- Salida parcial: el costo se prorratea sobre unidades menores con **un único redondeo HALF_UP**:
  `round(totalCost.minorUnits * issued / quantity)`; el remanente es
  `totalCost - cost = remainingCost` y `quantity - issued = remainingQuantity`, de modo que
  `costoAsignado + remanente = total` siempre, sin inventar ni perder unidades menores.

Ejemplo de aceptación: dos ingresos de `10 × 100.00` y `10 × 150.00` producen
`quantity = 20`, `totalCost = 2500.00`, `unitCost = 125.000000000000`. Una salida de `4` calcula
costo de venta `500.00` y deja `quantity = 16`, `value = 2000.00`, `unitCost = 125.000000000000`.
Prorrateo con redondeo: `3` unidades por `100.00` y salida de `1` dan costo `33.33` y remanente
`66.67` (suma `100.00`).

### FIFO

- Cada ingreso crea una capa con `remainingQuantity = quantity` y `remainingCost = functionalMoney`
  (id de capa derivado del id de entrada; secuencia = última capa + 1, empezando en 0).
- Cada salida consume primero la capa más antigua con remanente y luego las siguientes. El costo de
  cada tramo se reparte con pesos decimales exactos mediante `Money.allocate([consumido, restante])`;
  si la capa se agota se asigna todo su `remainingCost` y queda en `0.00`. La suma de los tramos es
  exactamente el costo del `CostOfSaleRecord` (validado por `CostOfSaleRecordRules`).
- Ejemplo: capas de `10 × 100.00` y `10 × 150.00`; salida de `12` consume `10` por `1000.00` y `2`
  por `300.00` => costo `1300.00`; quedan `8` unidades de la segunda capa por `1200.00`.
- Reparto exacto sin pérdida de centavos: una capa de `3` unidades por `100.00` consumida en tres
  salidas de `1` asigna `33.33`, `33.34` y `33.33` (suma `100.00`); consumir la capa completa asigna
  todo el importe restante.

## Superficie pública de aplicación

### Comandos y consultas

- `CostingCommands` (estático, recibe `CostingUnitOfWork`, `CompanyScope` y DTO):
  - `setMethodConfig(unitOfWork, scope, dto)` → `CostMethodConfigDto`
  - `setFunctionalCurrency(unitOfWork, scope, dto)` → `CurrencyJSON`
  - `closePeriod(unitOfWork, scope, dto)` → `ClosedPeriodDto`
  - `recordEntry(unitOfWork, scope, dto)` → `RecordCostEntryResult`
  - `recordIssue(unitOfWork, scope, dto)` → `RecordCostIssueResult`
  - `recordAdjustment(unitOfWork, scope, dto)` → `RecordCostAdjustmentResult`
- `CostingQueries` (estático, recibe `CostingUnitOfWork`, `CompanyScope` y query):
  - `unitCost(unitOfWork, scope, { articleId, warehouseId })` → `UnitCostDto | null`
  - `inventoryValue(unitOfWork, scope, { articleId?, warehouseId? })` → `InventoryValueDto`
  - `costOfSales(unitOfWork, scope, { from, to })` → `CostOfSalesDto`
  - `costLayers(unitOfWork, scope, { articleId, warehouseId })` → `readonly CostLayerDto[]`
  - `costAdjustments(unitOfWork, scope, { articleId?, warehouseId? })` → `readonly CostAdjustmentDto[]`
- `runWithReadSnapshot(unitOfWork, scope, work)`: ejecuta una lectura con
  `CostingUnitOfWork.runReadOnly` cuando el adaptador lo implementa y cae a `run` si no. Todas las
  consultas de `CostingQueries` pasan por este helper.

DTOs de aplicación: `SourceReferenceDto`, `SetMethodConfigDto`, `CostMethodConfigDto`,
`SetFunctionalCurrencyDto`, `ClosePeriodDto`, `ClosedPeriodDto`, `CostEntryDto`, `RecordCostEntryDto`, `RecordCostEntryResult`,
`ConsumedCostLayerDto`, `CostOfSaleRecordDto`, `RecordCostIssueDto`, `RecordCostIssueResult`,
`CostAdjustmentDto`, `RecordCostAdjustmentDto`, `RecordCostAdjustmentResult`, `CostStateQueryDto`,
`InventoryValueQueryDto`, `CostOfSalesQueryDto`, `CostAdjustmentQueryDto`, `UnitCostDto`,
`InventoryValueDto`, `CostOfSalesDto`, `CostLayerDto`. Los DTO de negocio no incluyen `companyId`;
las cantidades y costos unitarios son strings decimales exactos, los importes usan `MoneyJSON`, las
fechas son ISO UTC y los resultados de comandos idempotentes son `{ status: "created" |
"alreadyRecorded", ... }`.

Puertos de aplicación: el contrato es `CostingUnitOfWork` (`run` y `runReadOnly` opcional),
`CostingTransaction`, `CostState`, `CostStateFilter`, `CostMethodConfigRepository`,
`CostingSettingsRepository`, `CostStateRepository`, `CostEntryInsertion`, `CostEntryRepository`,
`CostOfSaleInsertion`, `CostOfSaleRecordRepository`, `CostAdjustmentRepository`, `CostLedger`,
`ClosedPeriodRepository`, `ConfigurationLock`, más los compartidos `Clock`, `IdGenerator`,
`IdempotencyStore` y `OutboxStore`. `setMethodConfig` y `setFunctionalCurrency` toman el lock de
configuración exclusivo antes de leer o escribir; `recordEntry` toma el compartido.

### Catálogo estable de errores

Todos los errores de negocio descienden de `DomainError`; los de aplicación descienden de
`ApplicationError`. El `name` es el contrato estable para el host.

| Grupo | Nombres estables |
| --- | --- |
| Configuración y estados | `InvalidCostMethodError`, `MissingFunctionalCurrencyError`, `FunctionalCurrencyConflictError`, `CostMethodConflictError`, `CostStateNotFoundError` |
| Entradas y conversión (DV3) | `MissingCostEntryExchangeRateError`, `InvalidCostEntryExchangeRateError`, `NegativeCostEntryMoneyError`, `InvalidCostEntryQuantityError` |
| Cronología y stock (DV2) | `RetroactiveMovementDateError`, `InsufficientWeightedAverageQuantityError`, `InsufficientFifoQuantityError`, `DuplicateFifoLayerEntryError`, `UnorderedFifoCostLayersError` |
| Ajustes y período cerrado (DV4) | `CostAdjustmentClosedPeriodError`, `CostAdjustmentZeroStockError`, `CostAdjustmentNegativeCostError`, `CostAdjustmentTargetRequiredError`, `CostAdjustmentTargetNotFoundError`, `CostAdjustmentNegativeLayerCostError`, `CostAdjustmentCurrencyMismatchError`, `ZeroCostAdjustmentAmountError`, `InvalidCostAdjustmentReasonError`, `InvalidCostAdjustmentSourceError` |
| Origen y comandos | `SourceReferenceConflictError`, `InvalidCostingCommandError`, `InvalidCostingQueryError`, `InvalidSourceReferenceKindError`, `InvalidIdempotencyKeyError` |
| Idempotencia (con `code`) | `IdempotencyKeyConflictError` (`IDEMPOTENCY_KEY_CONFLICT`), `IdempotencyInProgressError` (`IDEMPOTENCY_IN_PROGRESS`), `IdempotencyRecordIncompleteError` (`IDEMPOTENCY_RECORD_INCOMPLETE`), `InvalidIdempotencyKeyError` (`INVALID_IDEMPOTENCY_KEY`) |
| Outbox (con `code`) | `InvalidOutboxPayloadError` (`INVALID_OUTBOX_PAYLOAD`), `InvalidOutboxRequestError` (`INVALID_OUTBOX_REQUEST`), `OutboxDuplicateMessageError` (`OUTBOX_DUPLICATE_MESSAGE`) |
| Identificadores y valores | `InvalidArticleIdError`, `InvalidWarehouseIdError`, `InvalidQuantityError`, `NonPositiveQuantityError`, `InvalidUnitCostError`, `NegativeUnitCostError`, `InvalidCompanyIdError`, `InvalidActorIdError` y los `Invalid*IdError` de cada identificador opaco |

El catálogo detallado por constructor y los errores del adaptador PostgreSQL están en la
[guía de integración](docs/integrator.md) y en el [README de PostgreSQL](packages/postgres/README.md).

### Adaptador en memoria

`createMemoryCostingStore({ clock?, idGenerator? })` devuelve `{ unitOfWork, listOutboxMessages }`:

- `unitOfWork.run(scope, work)` serializa ejecuciones en una cola y trabaja sobre una copia del
  estado de la empresa; si `work` falla, el estado original queda intacto (rollback atómico).
- `unitOfWork.runReadOnly(scope, work)` corre en la misma cola sobre una copia clonada del estado y
  descarta los cambios al terminar (lectura consistente sin commit); es el snapshot que usan las
  consultas a través de `runWithReadSnapshot`.
- El estado se aísla por `CompanyScope` (configuración, moneda, estados, entradas, ventas, ajustes,
  períodos, idempotencia y outbox).
- `listOutboxMessages(scope)` devuelve los mensajes guardados de la empresa (copia inmutable, estado
  `pending` para los encolados); es una utilidad del adaptador en memoria para tests y desarrollo.
- `clock` e `idGenerator` son inyectables para resultados deterministas; por defecto usa el reloj del
  sistema e ids `memory-<n>`. No es almacenamiento durable.

El adaptador PostgreSQL expone la misma semántica transaccional y de aislamiento a través de
`PgValuationDb` (ver [README de PostgreSQL](packages/postgres/README.md)).

## Contratos con Billing, Inventory, Contabilidad y host

- **Ids opacos y snapshots:** Valuation recibe `articleId`, `warehouseId` y `SourceReference`
  (`kind`: `purchase` | `movement` | `manual`, `referenceId`) como strings opacos; no importa
  Billing, Inventory, Contabilidad ni otro motor, y ninguna de sus tablas referencia tablas de otro
  schema.
- **Billing:** entrega las entradas de costo con `recordEntry`: cantidad exacta, `documentMoney` con
  la moneda del documento, `exchangeRate` cuando la moneda difiere de la funcional de la empresa,
  `occurredAt` y opcionalmente `idempotencyKey`. El host arma el importe del documento con los
  componentes de costo que Billing capture (D9); Valuation no desglosa componentes ni lee documentos
  de Billing. La referencia de origen `purchase` identifica el documento/línea de origen.
- **Inventory:** entrega las salidas con `recordIssue`: artículo, depósito, cantidad, `occurredAt`,
  referencia de origen `movement` y opcionalmente `idempotencyKey`. Inventory no manda dinero;
  Valuation calcula y devuelve el costo de ventas. Los ingresos de cantidad sin costo pueden
  registrarse como entrada con referencia opaca (`manual` o `movement`) solo si el host provee el
  importe de costo correspondiente; Valuation no inventa costos.
- **Contabilidad/host:** consume `CostingQueries.costOfSales({ from, to })` o el outbox DV5 para
  obtener el costo de ventas y decide el asiento. Valuation no crea asientos ni impuestos.
- **Outbox DV5:** `recordIssue` encola en la misma transacción del hecho un `OutboxMessage` con
  `producer: "valuation"`, `messageId: "cost-of-sale:<recordId>"`,
  `topic: "valuation.cost-of-sale-recorded"`, `companyId`, `aggregateId: <recordId>`,
  `idempotencyKey: "cost-of-sale:<recordId>:recorded"`, `payloadVersion: 1` y `payload`:
  `{ payloadVersion: 1, costOfSaleRecordId, articleId, warehouseId, source: { kind, referenceId },
  quantity, cost: MoneyJSON, method, occurredAt }`. El payload no incluye `companyId` de negocio ni
  capas consumidas. El adapter en memoria guarda el mensaje en la misma copia transaccional y
  PostgreSQL en `valuation.outbox_message` con estado inicial `pending`; la paridad entre ambos
  (payload, campos, replay y única emisión) está cubierta por los tests de paridad. La entrega a
  consumidores (lease, reintentos, routing a `outbox_delivery`) es responsabilidad del coordinador
  del host.
- **Períodos cerrados (DV4):** el host registra un `ClosedPeriod` con `CostingCommands.closePeriod`
  (`{ startsAt, endsAt }`); el comando lo persiste en `valuation.closed_periods` (o en el estado en
  memoria) con id y `closedAt` generados por la transacción. `recordAdjustment` lee los períodos
  cerrados y rechaza ajustes cuya fecha caiga dentro de la ventana.

## Persistencia PostgreSQL (resumen)

- Schema `valuation` con migraciones versionadas `0001_init.{up,down}.sql`,
  `0002_idempotency_outbox.{up,down}.sql` y `0003_adjustment_source.{up,down}.sql`, runner con
  bloqueo consultivo, libro `valuation.schema_migrations` y checksum SHA-256. La migración `0003`
  agrega `source_kind`/`source_reference_id` a `cost_adjustments`, backfillea las filas existentes
  como `manual` con el id del ajuste y agrega el check de `kind` y la unicidad por empresa.
- Tablas: `method_configs`, `settings`, `weighted_average_states`, `cost_entries`, `cost_layers`,
  `cost_of_sale_records`, `cost_of_sale_layer_consumptions`, `cost_adjustments` (con origen único por
  empresa), `closed_periods`, `idempotency_keys`, `outbox_message` y `outbox_delivery`. Todas tienen
  `company_id text not null`, claves primarias/únicas/FK compuestas por empresa, checks de
  cantidades/importes/métodos y RLS `ENABLE` + `FORCE` con la política `tenant_isolation` contra
  `current_setting('app.company_id', true)`.
- El rol de aplicación lo provisiona el host sin `BYPASSRLS` ni ownership; `PgSession` fija
  `app.company_id` de forma transacción-local antes de cada unidad de trabajo. La migración `0002`
  crea condicionalmente el rol `erp_outbox_coordinator` (sin `BYPASSRLS`, `nologin`, sin privilegios)
  con una política permisiva solo sobre `outbox_message` y `outbox_delivery` para el coordinador del
  host.
- Concurrencia y lectura: locks consultivos transaccionales por empresa para configuración
  (compartido para registros, exclusivo para cambios, con orden config → par/origen), por
  (empresa, artículo, depósito) y por origen opaco, más upserts/inserciones condicionales para
  idempotencia y outbox. Las consultas corren en `runReadOnly` con transacción `REPEATABLE READ READ
  ONLY` y `app.company_id` local. Los tests reales cubren entradas simultáneas, carreras por las
  últimas unidades, fuente duplicada, misma clave idempotente, locks de configuración y snapshots de
  lectura.
- Las capas FIFO se persisten por diff: se insertan solo las capas nuevas, se actualizan solo las
  modificadas y se borran solo las ausentes. El benchmark reproducible
  ([`benchmarks/fifo-2026-12-30.md`](packages/postgres/benchmarks/fifo-2026-12-30.md), script
  `scripts/bench-fifo.mjs`) observó con 1k/10k capas una salida de 1 unidad en 135.02 ms / 606.58 ms
  y 1/0/0 filas actualizadas/insertadas/borradas.
- Detalle de schema, roles, locks y runner en el
  [README de PostgreSQL](packages/postgres/README.md).

## Limitaciones y deuda declarada

- **Integraciones y coordinación son del host:** no hay broker, worker de entrega, coordinador de
  outbox ni cliente de Billing/Inventory/Contabilidad dentro de Valuation; los tests usan fixtures
  locales y adaptadores propios. No hay imports entre motores.
- **Períodos cerrados sin consulta pública:** se registran con `closePeriod`, pero no hay consulta
  pública que liste los períodos cerrados; el host los conoce por el resultado del comando o por el
  puerto `tx.closedPeriods`.
- **Estado persistido:** el promedio ponderado se guarda como estado y FIFO como capas (persistidas
  por diff, sin reescribir las filas sin cambios); las consultas rearman el estado FIFO desde sus
  capas y no reproducen todo el libro de entradas/ajustes en cada lectura.
- **Retención de idempotencia:** `valuation.idempotency_keys.expires_at` existe con vencimiento por
  defecto a 30 días, pero no hay job de purga implementado; la retención es responsabilidad del host.
- **Avisos de revisión declarados (T7.3, L6):** R3-002 — los tests de aislamiento usan stores
  separados en vez de particionar un mismo store; R3-003 — ramas de rechazo del outbox quedan sin
  cobertura completa. No bloquean la entrega y se dejan documentados como deuda.
- **Fuera de alcance:** cantidades físicas/stock (Inventory), precios de venta/compras/facturación
  (Billing), asientos contables (Contabilidad), márgenes e informes (host/Reporting), impuestos,
  múltiples monedas sin decisión de moneda funcional, HTTP/auth/RBAC.

## Documentación y contratos transversales

- [`docs/integrator.md`](docs/integrator.md) — guía de integración: comandos/consultas con memoria o
  PostgreSQL, DTOs, errores, consumo del evento DV5 y provisión de migraciones/roles.
- [`docs/engineering-standard.md`](../../docs/engineering-standard.md) — estándar de ingeniería y
  reglas de escritura obligatorias.
- [`docs/multiempresa.md`](../../docs/multiempresa.md) — `CompanyScope`, pool compartido y RLS con
  `app.company_id` transaccional.
- [`docs/migraciones.md`](../../docs/migraciones.md) — migraciones `NNNN_nombre.{up,down}.sql`,
  checksum, bloqueo consultivo y verificación.
- [`docs/idempotencia.md`](../../docs/idempotencia.md) — claves idempotentes, fingerprint canónico,
  concurrencia, replay y retención.
- [`docs/outbox-inbox.md`](../../docs/outbox-inbox.md) — outbox transaccional, inbox, lease y
  coordinación durable del host.
- [`odd/tasks/valuation.md`](odd/tasks/valuation.md) — plan, specs S7, decisiones DV1–DV5 y log de
  tasks.
- Skill local: [`.agents/skills/pragmatic-engineering/SKILL.md`](.agents/skills/pragmatic-engineering/SKILL.md).

## Tests y gates

Los tests son `node:test` en `packages/*/tests/**/*.test.mjs` e importan el JavaScript compilado en
`dist/`, así que hay que construir antes de probar. Desde la raíz:

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier (no incluye Markdown)
```

Para correr solo Valuation (core primero, porque el adaptador typechequea contra sus declaraciones):

```bash
pnpm --filter @pazos-dev/valuation-core run build
pnpm --filter @pazos-dev/valuation-core run test
pnpm --filter @pazos-dev/valuation-postgres run build
pnpm --filter @pazos-dev/valuation-postgres run test
```

La suite actual tiene 64/64 tests en core y 29/29 en PostgreSQL real (incluye locks de
configuración, snapshots de lectura, persistencia FIFO por diff, identidad durable de ajustes y
migración `0003`). Los tests de
`valuation-postgres` levantan un cluster PostgreSQL descartable en el directorio temporal del sistema
(`initdb`/`pg_ctl`/`pg_isready`) cuando `VALUATION_TEST_DATABASE_URL` no está definido; si la variable
existe, se usa como servidor administrativo para crear y borrar una base temporal
`valuation_test_<hex>` por corrida. Rechazan `NODE_ENV=production` y bases que no sigan el patrón
`valuation_test_<hex>`, y corren los archivos en serie (`node --test --test-concurrency=1`) porque
cada archivo parte el schema `valuation` desde cero.
