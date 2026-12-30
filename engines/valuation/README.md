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

## Estado actual (T7.6)

T7.1–T7.4 implementaron el motor completo: paquetes `@pazos-dev/valuation-core` y
`@pazos-dev/valuation-postgres`, dominio de costeo, aplicación CQRS con adaptador en memoria y
persistencia PostgreSQL con RLS, idempotencia y outbox. T7.5 cerró la documentación de métodos,
eventos y contratos. T7.6 agrega la integración de salidas no-venta: comandos `recordLoss`,
`recordServiceConsumption`, `recordPurchaseReturn`, `recordTransfer` y `recordCustomerReturn`,
registros `CostOutflowRecord`/`CostTransferRecord`, eventos outbox por propósito, consultas
`costOutflows`/`costTransfers` y la migración PostgreSQL `0004_outflows_transfers`. No hay features
declaradas fuera de este documento ni integraciones reales con otros motores dentro de Valuation.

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
  calcula sobre entradas de costo, registros de costo de ventas, salidas no-venta (`CostOutflowRecord`)
  y transferencias (`CostTransferRecord`, en origen y en destino); los ajustes no son movimientos y
  no participan de esa cronología. Una devolución a proveedor con `targetEntryId` FIFO sin remanente
  suficiente falla con `InsufficientFifoEntryQuantityError`.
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

### T7.6 · Salidas no-venta, transferencias y devolución de cliente

- `recordIssue` sigue siendo exclusivamente venta/COGS (DV5). Las demás salidas de stock usan
  comandos separados por propósito y no aparecen en `costOfSales`:
  - `recordLoss` (pérdida/merma), `recordServiceConsumption` (consumo de repuesto/servicio) y
    `recordPurchaseReturn` (devolución a proveedor) consumen el estado del depósito/artículo según
    su método vigente y crean un `CostOutflowRecord` inmutable.
  - `recordTransfer` mueve cantidad y costo exacto de un depósito origen a uno destino en una sola
    unidad de trabajo; es el mismo artículo entre dos depósitos distintos de la misma empresa.
  - `recordCustomerReturn` (devolución de cliente o sobrante de conteo) crea un `CostEntry` con
    costo explícito y conversión DV3 si corresponde, e ingresa stock al estado del depósito.
- `CostOutflowRecord` tiene `purpose` (`loss` | `service-consumption` | `purchase-return`), artículo,
  depósito, `source`, cantidad, `cost` en moneda funcional, `method`, `consumedLayers` (vacío en
  promedio ponderado; obligatorio y exacto en FIFO), `targetEntryId` opcional (solo permitido en
  `purchase-return`) y `occurredAt`/`recordedAt`. Sus identificadores opacos son
  `CostOutflowRecordId` y `CostTransferRecordId`.
- `recordPurchaseReturn` acepta `targetEntryId` opcional. En FIFO con target consume solo la capa de
  esa entrada y falla con `InsufficientFifoEntryQuantityError` si no alcanza o el target no existe.
  Sin target consume por el método vigente (FIFO más antigua o promedio ponderado). En promedio
  ponderado el target se guarda para trazabilidad, pero el costo se calcula con el promedio actual.
- `CostTransferRecord` guarda `originWarehouseId`, `destinationWarehouseId`, `originMethod`,
  `destinationMethod`, cantidad, costo exacto y `consumedLayers` del origen FIFO. Origen y destino
  deben ser distintos (`SameCostTransferWarehouseError`). El destino promedio suma cantidad y costo
  con `receiveCost`; el destino FIFO crea capas con `receiveCostChunks` a partir de los tramos
  consumidos del origen (o de un único tramo si el origen es promedio ponderado), preservando la
  suma exacta de dinero sin redondeos y con ids de entrada sintéticos `<transferId>:<index>`.
- La cronología DV2 se exige en el par origen y en el par destino de una transferencia y en el par
  de cada salida. Todos los comandos nuevos son idempotentes por `SourceReference` durable más
  `idempotencyKey` opcional: un replay devuelve `alreadyRecorded` sin duplicar estado ni outbox, y un
  payload distinto para la misma fuente falla con `SourceReferenceConflictError`.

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

### Salidas no-venta y transferencias

- Una salida no-venta consume igual que una venta (prorrateo HALF_UP en promedio ponderado, capas
  más antiguas en FIFO) pero registra un `CostOutflowRecord` en vez de un `CostOfSaleRecord`; el
  costo de ventas y su evento outbox no cambian.
- En una transferencia FIFO→FIFO cada capa consumida del origen se convierte en una capa del destino
  con la misma cantidad y el mismo costo del tramo; los `entryId` son `<transferId>:0`,
  `<transferId>:1`, etc. y las secuencias continúan desde la última capa del destino. Una
  transferencia promedio ponderado→FIFO produce una única capa `<transferId>:0` con toda la cantidad
  y el costo. Ejemplo: origen FIFO `10 × 1000.00` + `10 × 1500.00`, transferencia de `12` cuesta
  `1300.00` y deja en el destino `10 × 1000.00` + `2 × 300.00`. Sin pérdida de centavos: origen
  `3 × 100.00`, transferencia de `2` por `66.67` deja `33.33` en el origen y exactamente `66.67` en
  el destino.

## Superficie pública de aplicación

### Comandos y consultas

- `CostingCommands` (estático, recibe `CostingUnitOfWork`, `CompanyScope` y DTO):
  - `setMethodConfig(unitOfWork, scope, dto)` → `CostMethodConfigDto`
  - `setFunctionalCurrency(unitOfWork, scope, dto)` → `CurrencyJSON`
  - `closePeriod(unitOfWork, scope, dto)` → `ClosedPeriodDto`
  - `recordEntry(unitOfWork, scope, dto)` → `RecordCostEntryResult`
  - `recordIssue(unitOfWork, scope, dto)` → `RecordCostIssueResult` (venta/COGS)
  - `recordAdjustment(unitOfWork, scope, dto)` → `RecordCostAdjustmentResult`
  - `recordLoss(unitOfWork, scope, dto)` → `RecordCostLossResult`
  - `recordServiceConsumption(unitOfWork, scope, dto)` → `RecordCostServiceConsumptionResult`
  - `recordPurchaseReturn(unitOfWork, scope, dto)` → `RecordCostPurchaseReturnResult`
  - `recordTransfer(unitOfWork, scope, dto)` → `RecordCostTransferResult`
  - `recordCustomerReturn(unitOfWork, scope, dto)` → `RecordCostCustomerReturnResult`
- `CostingQueries` (estático, recibe `CostingUnitOfWork`, `CompanyScope` y query):
  - `unitCost(unitOfWork, scope, { articleId, warehouseId })` → `UnitCostDto | null`
  - `inventoryValue(unitOfWork, scope, { articleId?, warehouseId? })` → `InventoryValueDto`
  - `costOfSales(unitOfWork, scope, { from, to })` → `CostOfSalesDto` (solo ventas)
  - `costLayers(unitOfWork, scope, { articleId, warehouseId })` → `readonly CostLayerDto[]`
  - `costAdjustments(unitOfWork, scope, { articleId?, warehouseId? })` → `readonly CostAdjustmentDto[]`
  - `costOutflows(unitOfWork, scope, { purpose?, articleId?, warehouseId?, from?, to? })` →
    `CostOutflowQueryResultDto` (`records`, `total` en moneda funcional; ventana opcional `[from, to)`)
  - `costTransfers(unitOfWork, scope, { articleId?, warehouseId?, from?, to? })` →
    `CostTransferQueryResultDto` (`records`; `warehouseId` matchea origen o destino)
- `runWithReadSnapshot(unitOfWork, scope, work)`: ejecuta una lectura con
  `CostingUnitOfWork.runReadOnly` cuando el adaptador lo implementa y cae a `run` si no. Todas las
  consultas de `CostingQueries` pasan por este helper.

DTOs de aplicación: `SourceReferenceDto`, `SetMethodConfigDto`, `CostMethodConfigDto`,
`SetFunctionalCurrencyDto`, `ClosePeriodDto`, `ClosedPeriodDto`, `CostEntryDto`, `RecordCostEntryDto`, `RecordCostEntryResult`,
`ConsumedCostLayerDto`, `CostOfSaleRecordDto`, `RecordCostIssueDto`, `RecordCostIssueResult`,
`CostAdjustmentDto`, `RecordCostAdjustmentDto`, `RecordCostAdjustmentResult`, `CostStateQueryDto`,
`InventoryValueQueryDto`, `CostOfSalesQueryDto`, `CostAdjustmentQueryDto`, `UnitCostDto`,
`InventoryValueDto`, `CostOfSalesDto`, `CostLayerDto`, `CostOutflowRecordDto`, `CostTransferRecordDto`,
`RecordCostLossDto`, `RecordCostLossResult`, `RecordCostServiceConsumptionDto`,
`RecordCostServiceConsumptionResult`, `RecordCostPurchaseReturnDto`,
`RecordCostPurchaseReturnResult`, `RecordCostOutflowResult`, `RecordCostTransferDto`,
`RecordCostTransferResult`, `RecordCostCustomerReturnDto`, `RecordCostCustomerReturnResult`,
`CostOutflowQueryDto`, `CostOutflowQueryResultDto`, `CostTransferQueryDto`,
`CostTransferQueryResultDto`. Los DTO de negocio no incluyen `companyId`;
las cantidades y costos unitarios son strings decimales exactos, los importes usan `MoneyJSON`, las
fechas son ISO UTC y los resultados de comandos idempotentes son `{ status: "created" |
"alreadyRecorded", ... }`.

Puertos de aplicación: el contrato es `CostingUnitOfWork` (`run` y `runReadOnly` opcional),
`CostingTransaction`, `CostState`, `CostStateFilter`, `CostMethodConfigRepository`,
`CostingSettingsRepository`, `CostStateRepository`, `CostEntryInsertion`, `CostEntryRepository`,
`CostOfSaleInsertion`, `CostOfSaleRecordRepository`, `CostAdjustmentRepository`,
`CostOutflowRepository`, `CostOutflowInsertion`, `CostOutflowFilter`, `CostTransferRepository`,
`CostTransferInsertion`, `CostTransferFilter`, `CostLedger`, `ClosedPeriodRepository`,
`ConfigurationLock`, más los compartidos `Clock`, `IdGenerator`, `IdempotencyStore` y `OutboxStore`.
`CostLedger` expone `entries`, `costOfSales`, `outflows`, `transfers`, `adjustments` y
`lastMovementAt`, que considera entradas, ventas, salidas no-venta y transferencias (origen y
destino) sin ajustes. `setMethodConfig` y `setFunctionalCurrency` toman el lock de configuración
exclusivo antes de leer o escribir; `recordEntry`, `recordTransfer` y `recordCustomerReturn` toman
el compartido.

### Catálogo estable de errores

Todos los errores de negocio descienden de `DomainError`; los de aplicación descienden de
`ApplicationError`. El `name` es el contrato estable para el host.

| Grupo | Nombres estables |
| --- | --- |
| Configuración y estados | `InvalidCostMethodError`, `MissingFunctionalCurrencyError`, `FunctionalCurrencyConflictError`, `CostMethodConflictError`, `CostStateNotFoundError` |
| Entradas y conversión (DV3) | `MissingCostEntryExchangeRateError`, `InvalidCostEntryExchangeRateError`, `NegativeCostEntryMoneyError`, `InvalidCostEntryQuantityError` |
| Cronología y stock (DV2) | `RetroactiveMovementDateError`, `InsufficientWeightedAverageQuantityError`, `InsufficientFifoQuantityError`, `InsufficientFifoEntryQuantityError`, `InvalidFifoEntryTargetError`, `InvalidFifoQuantityError`, `InvalidFifoCostChunksError`, `DuplicateFifoLayerEntryError`, `UnorderedFifoCostLayersError` |
| Salidas no-venta (T7.6) | `InvalidCostOutflowPurposeError`, `InvalidCostOutflowTargetError`, `UnexpectedCostOutflowTargetError`, `InvalidCostOutflowRecordIdError`, `InvalidCostOutflowRecordError`, `InvalidCostOutflowRecordQuantityError`, `InvalidCostOutflowRecordCostError`, `NegativeCostOutflowRecordCostError`, `InvalidCostOutflowRecordConsumedLayersError`, `UnexpectedWeightedAverageCostOutflowLayersError`, `MissingFifoCostOutflowLayersError`, `CostOutflowConsumedLayersMismatchError`, `InvalidCostOutflowRecordOccurredAtError`, `InvalidCostOutflowRecordRecordedAtError` |
| Transferencias (T7.6) | `SameCostTransferWarehouseError`, `InvalidCostTransferRecordIdError`, `InvalidCostTransferRecordError`, `InvalidCostTransferRecordQuantityError`, `InvalidCostTransferRecordCostError`, `NegativeCostTransferRecordCostError`, `InvalidCostTransferRecordConsumedLayersError`, `UnexpectedWeightedAverageCostTransferLayersError`, `MissingFifoCostTransferLayersError`, `CostTransferConsumedLayersMismatchError`, `InvalidCostTransferRecordOccurredAtError`, `InvalidCostTransferRecordRecordedAtError` |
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
- El estado se aísla por `CompanyScope` (configuración, moneda, estados, entradas, ventas,
  salidas no-venta, transferencias, ajustes, períodos, idempotencia y outbox).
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
- **Inventory:** sigue siendo dueño de las cantidades físicas y no manda dinero ni llama a Valuation.
  El host traduce cada hecho de Inventory (y el costo que aporte Billing o el documento de compra) a
  un comando de Valuation:
  - `purchase` / recepción con costo → `recordEntry` (Billing aporta `documentMoney` y tasa);
  - `sale` → `recordIssue` (COGS, DV5);
  - `repair` / consumo de servicio → `recordServiceConsumption`;
  - `writeOff` / faltante de conteo → `recordLoss`;
  - devolución a proveedor → `recordPurchaseReturn` (con `targetEntryId` original si se conoce; si
    no, método vigente);
  - devolución de cliente / sobrante de conteo → `recordCustomerReturn`;
  - traslado origen→destino entre depósitos → `recordTransfer`.
  Inventory y Billing no importan el paquete de Valuation y Valuation no importa los suyos: el host
  orquesta la traducción con ids opacos y snapshots. Cada operación es idempotente por
  `SourceReference` durable más `idempotencyKey` opcional. Los ingresos de cantidad sin costo pueden
  registrarse como entrada/customer return solo si el host provee el importe de costo
  correspondiente; Valuation no inventa costos. La tabla completa está en la
  [guía de integración](docs/integrator.md#4-mapeo-de-hechos-del-host-a-comandos-de-valuation).
- **Contabilidad/host:** consume `CostingQueries.costOfSales({ from, to })` o el outbox DV5 para
  obtener el costo de ventas y decide el asiento. También puede consultar `costOutflows` y
  `costTransfers` para costos que no son venta. Valuation no crea asientos ni impuestos.
- **Outbox v1 (misma UoW):** cada creación efectiva de venta, salida no-venta, transferencia o
  devolución de cliente encola en la misma transacción un `OutboxMessage` con
  `producer: "valuation"`, `companyId`, `aggregateId` igual al id del registro y
  `payloadVersion: 1`; el payload no incluye `companyId` de negocio ni capas consumidas. Replays por
  origen o clave no emiten un segundo mensaje. El adapter en memoria guarda el mensaje en la misma
  copia transaccional y PostgreSQL en `valuation.outbox_message` con estado inicial `pending`; la
  entrega (lease, reintentos, routing a `outbox_delivery`) es del coordinador del host.

  | `topic` | `messageId` / `idempotencyKey` | `payload` (además de `payloadVersion: 1`) |
  | --- | --- | --- |
  | `valuation.cost-of-sale-recorded` | `cost-of-sale:<recordId>` / `cost-of-sale:<recordId>:recorded` | `{ costOfSaleRecordId, articleId, warehouseId, source, quantity, cost, method, occurredAt }` |
  | `valuation.cost-loss-recorded` (`purpose: "loss"`) | `cost-outflow:<recordId>` / `cost-outflow:<recordId>:recorded` | `{ recordId, purpose, articleId, warehouseId, source, quantity, cost, method, occurredAt }` (sin `targetEntryId`) |
  | `valuation.cost-service-consumption-recorded` (`purpose: "service-consumption"`) | `cost-outflow:<recordId>` / `cost-outflow:<recordId>:recorded` | igual al anterior con `purpose: "service-consumption"` |
  | `valuation.purchase-return-cost-recorded` (`purpose: "purchase-return"`) | `cost-outflow:<recordId>` / `cost-outflow:<recordId>:recorded` | `{ recordId, purpose, articleId, warehouseId, source, quantity, cost, method, targetEntryId?, occurredAt }`; `targetEntryId` solo está presente si el comando lo recibió |
  | `valuation.cost-transferred-recorded` | `cost-transfer:<recordId>` / `cost-transfer:<recordId>:recorded` | `{ recordId, articleId, originWarehouseId, destinationWarehouseId, source, quantity, cost, originMethod, destinationMethod, occurredAt }` |
  | `valuation.customer-return-cost-recorded` | `customer-return:<entryId>` / `customer-return:<entryId>:recorded` | `{ entryId, articleId, warehouseId, source, quantity, cost, occurredAt }` (`cost` es el costo funcional) |

  El campo `source` del payload tiene forma `{ kind, referenceId }`; los `cost` usan `MoneyJSON`.
- **Períodos cerrados (DV4):** el host registra un `ClosedPeriod` con `CostingCommands.closePeriod`
  (`{ startsAt, endsAt }`); el comando lo persiste en `valuation.closed_periods` (o en el estado en
  memoria) con id y `closedAt` generados por la transacción. `recordAdjustment` lee los períodos
  cerrados y rechaza ajustes cuya fecha caiga dentro de la ventana.

## Persistencia PostgreSQL (resumen)

- Schema `valuation` con migraciones versionadas `0001_init.{up,down}.sql`,
  `0002_idempotency_outbox.{up,down}.sql`, `0003_adjustment_source.{up,down}.sql` y
  `0004_outflows_transfers.{up,down}.sql`, runner con bloqueo consultivo, libro
  `valuation.schema_migrations` y checksum SHA-256. La migración `0003` agrega
  `source_kind`/`source_reference_id` a `cost_adjustments`, backfillea las filas existentes como
  `manual` con el id del ajuste y agrega el check de `kind` y la unicidad por empresa. La migración
  `0004` crea las tablas de salidas no-venta y transferencias, con unicidad de origen por empresa,
  checks, índices por filtro, RLS forzada y FKs compuestas, y libera `cost_layers_entry_fk` para que
  las capas creadas por transferencias FIFO con `entry_id` sintético `<transferId>:<index>` no
  violen la FK a `cost_entries`. `0004.down` elimina esas tablas y restaura la FK; revertir con
  capas de transferencia presentes puede fallar porque sus `entry_id` no existen en `cost_entries`.
  `target_entry_id` de salidas no tiene FK, consistente con `cost_adjustments`.
- Tablas: `method_configs`, `settings`, `weighted_average_states`, `cost_entries`, `cost_layers`,
  `cost_of_sale_records`, `cost_of_sale_layer_consumptions`, `cost_adjustments` (con origen único por
  empresa), `cost_outflow_records`, `cost_outflow_consumptions`, `cost_transfer_records`,
  `cost_transfer_consumptions`, `closed_periods`, `idempotency_keys`, `outbox_message` y
  `outbox_delivery`. Todas tienen `company_id text not null`, claves primarias/únicas/FK compuestas
  por empresa, checks de cantidades/importes/métodos y RLS `ENABLE` + `FORCE` con la política
  `tenant_isolation` contra `current_setting('app.company_id', true)`.
- Las tablas de salidas/transferencias usan `unique (company_id, source_kind, source_reference_id)`
  en `cost_outflow_records` y `cost_transfer_records`; las de consumos referencian su registro por FK
  compuesta, tienen PK `(company_id, <record>_id, sequence)`, unicidad por capa y checks de
  cantidad/importe/texto/secuencia. En `recordTransfer` los locks de ambos pares artículo/depósito se
  toman en orden determinista por `warehouseId` (evita deadlock en transferencias opuestas) y toma el
  lock de configuración compartido antes de resolver el método del destino; `recordCustomerReturn`
  también toma el lock de configuración compartido.
- El rol de aplicación lo provisiona el host sin `BYPASSRLS` ni ownership; `PgSession` fija
  `app.company_id` de forma transacción-local antes de cada unidad de trabajo. La migración `0002`
  crea condicionalmente el rol `erp_outbox_coordinator` (sin `BYPASSRLS`, `nologin`, sin privilegios)
  con una política permisiva solo sobre `outbox_message` y `outbox_delivery` para el coordinador del
  host.
- Concurrencia y lectura: locks consultivos transaccionales por empresa para configuración
  (compartido para registros que resuelven método, exclusivo para cambios, con orden config →
  par/origen), por (empresa, artículo, depósito) y por origen opaco, más upserts/inserciones
  condicionales para idempotencia y outbox. Las transferencias toman los dos pares en orden
  determinista. Las consultas corren en `runReadOnly` con transacción `REPEATABLE READ READ ONLY` y
  `app.company_id` local. Los tests reales cubren entradas simultáneas, carreras por las últimas
  unidades (venta vs salida no-venta y transferencias opuestas), fuente duplicada, misma clave
  idempotente, locks de configuración y snapshots de lectura.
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
  capas y no reproducen todo el libro de entradas/ajustes en cada lectura. Las capas creadas por
  transferencias FIFO usan `entry_id` sintético `<transferId>:<index>` y no tienen fila en
  `cost_entries`; `0004` quitó `cost_layers_entry_fk` por ese motivo y `0004.down` la restaura (un
  rollback con capas de transferencia existentes puede fallar). `target_entry_id` de
  `cost_outflow_records` no tiene FK, igual que `cost_adjustments`; en promedio ponderado la
  devolución a proveedor con target lo conserva solo para trazabilidad.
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
  PostgreSQL, DTOs, mapeo host→Valuation, errores, outbox v1 y provisión de migraciones/roles.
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

La suite actual tiene 97/97 tests en core y 54/54 en PostgreSQL real (incluye locks de
configuración, snapshots de lectura, persistencia FIFO por diff, identidad durable de ajustes,
migración `0003`, `0004_outflows_transfers`, paridad y concurrencia de salidas no-venta,
transferencias y devolución de cliente, atomicidad y RLS de las tablas nuevas). Los tests de
`valuation-postgres` levantan un cluster PostgreSQL descartable en el directorio temporal del sistema
(`initdb`/`pg_ctl`/`pg_isready`) cuando `VALUATION_TEST_DATABASE_URL` no está definido; si la variable
existe, se usa como servidor administrativo para crear y borrar una base temporal
`valuation_test_<hex>` por corrida. Rechazan `NODE_ENV=production` y bases que no sigan el patrón
`valuation_test_<hex>`, y corren los archivos en serie (`node --test --test-concurrency=1`) porque
cada archivo parte el schema `valuation` desde cero.
