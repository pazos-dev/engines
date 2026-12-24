# Billing — operaciones, contratos, errores y runbook

Este documento describe la superficie pública de Billing, el manejo de errores y los procedimientos
operativos para idempotencia, outbox/inbox, posteo contable y autorización fiscal. El schema y las
migraciones están en [`schema.md`](schema.md); el estado de aceptación y gates, en
[`readiness.md`](readiness.md).

## 1. Paquetes y contratos públicos

| Paquete | Contenido |
| --- | --- |
| `@pazos-dev/billing-core` | Dominio puro y aplicación CQRS: agregados comerciales, cálculo exacto, comandos/consultas, puertos, errores y tipos. Sin framework, I/O, reloj ni base de datos. |
| `@pazos-dev/billing-postgres` | `BillingDb`, `PgSession`, `PgUnitOfWork`, stores sobre PostgreSQL, runner de migraciones y codecs exactos de dinero/decimales. |
| `@pazos-dev/billing-bench` | Paquete privado de benchmarks reproducibles (`engines/billing/bench`), fuera de `pnpm check` y dentro de lint/format. |

El core exporta:

- **Clase de invocación**: `Billing` (con `BillingDeps` y `BillingOptions`), la fachada única para
  instanciar y manejar todo el motor; ver [Clase de invocación `Billing`](#clase-de-invocación-billing).
- **Contexto y errores base**: `CompanyScope`, `CompanyScopeError`, `DomainError`,
  `ApplicationError`, `ValidityWindow`, `ValidityWindowError`.
- **Cálculo y configuración**: `CommercialCalculation`, `RoundingPolicy`, `PriceSnapshot`,
  `TaxDefinition`, `RoundingPolicySetting` y sus errores; puertos `TaxDefinitionStore` y
  `RoundingPolicyStore`.
- **Ventas y compras**: `Quote`, `Sale`, `Purchase`, `QuoteCommands`, `SaleCommands`,
  `PurchaseCommands`, `QuoteQueries`, `SaleQueries`, `PurchaseQueries`, `SaleLine`, `PurchaseLine`,
  `PurchaseCostBreakdown`, `SupplierVoucher`, `PartySnapshot`.
- **Facturación y notas**: `Invoice`, `InvoiceLine`, `InvoiceLineSource`, `InvoiceCommands`,
  `InvoiceQueries`, `DocumentSeries`, `DocumentSeriesCommands`, `DocumentSeriesQueries`,
  `CreditNote`, `DebitNote`, `NoteLine`, `NoteCommands`, `NoteQueries`, `SourceUsageAllocator`,
  `NoteAllocator`, `IssuerSnapshot`, `PriceSnapshot`.
- **Cumplimiento**: `Delivery`, `DeliveryLine`, `GoodsReceipt`, `GoodsReceiptLine`, `Return`,
  `ReturnLine`, `FulfillmentCommands`, `FulfillmentQueries`, `StockPort` y errores `StockError`.
- **Obligaciones**: `PaymentObligation`, `PaymentPlan`, `ObligationQueries`.
- **Integración contable**: `PostingJob`, `PostingJobBuilder`, `PostingJobLine`, `AccountingMapping`,
  `postingFactId`, `IntegrationCommands`, `IntegrationQueries`, `POSTING_DOCUMENT_KINDS`,
  `POSTING_ROLES`, `buildPostingRequestedMessage`, `registerFiscalOperation` (re-exportado),
  `sourceKeyOf`. La identidad del hecho es `postingFactId(documentKind, documentId)` =
  `<documentKind>:<documentId>`.
- **Fiscal**: `FiscalPort`, `FiscalOperation`, `FiscalSetting`, `FiscalCommands`, `FiscalQueries`,
  `FISCAL_AUTHORIZATION_REQUESTED_TOPIC`, `FISCAL_DOCUMENT_KINDS`,
  `FISCAL_OPERATION_STATUSES`.
- **Durabilidad**: `UnitOfWork`, `IdempotencyStore`, `OutboxStore`, `InboxStore`, y los errores y
  tipos de claim/lease.

### Clase de invocación `Billing`

`new Billing(deps, options)` (en `@pazos-dev/billing-core`) es la superficie única del motor:

- `deps` (`BillingDeps`): todos los puertos/stores durables del motor; `BillingDb` de
  `@pazos-dev/billing-postgres` la cumple estructuralmente y puede pasarse tal cual (o usarse
  `db.billing(options)`, que instancia la misma clase).
- `options`: `{ scope, clock, stock, fiscal }` donde `scope` es `CompanyScope` (o
  `{ companyId, actorId? }`), `clock` es el reloj del host, `stock` implementa `StockPort` y
  `fiscal` implementa `FiscalPort`.
- Cada método ejecuta `deps.unitOfWork.run(scope, ...)` y delega en los comandos/consultas
  correspondientes; una transacción anidada con el mismo ámbito se une a la del host. La instancia
  queda acotada a la empresa del `scope` al construirse.
- Métodos disponibles: presupuestos y ventas (`createQuote`, `updateQuote`, `sendQuote`,
  `acceptQuote`, `rejectQuote`, `markQuoteExpired`, `cancelQuote`, `reviseQuote`, `convertQuote`,
  `getQuote`, `listQuotes`, `getQuoteRevision`, `listQuoteRevisions`, `createSale`, `updateSale`,
  `confirmSale`, `closeSale`, `cancelSale`, `getSale`, `listSales`), compras (`createPurchase`,
  `updatePurchase`, `confirmPurchase`, `closePurchase`, `cancelPurchase`, `convertPurchaseQuote`,
  `getPurchase`, `listPurchases`), facturación/series/notas (`createInvoiceDraft`,
  `updateInvoiceDraft`, `issueInvoice`, `consumeSourceCapacity`, `registerSeries`,
  `setSeriesActive`, `assignNextNumber`, `issueCreditNote`, `issueDebitNote`, `getInvoice`,
  `listInvoices`, `getNote`, `listNotes`, `getSeries`, `listSeries`), cumplimiento
  (`releaseSaleStock`, `registerDelivery`, `registerGoodsReceipt`, `confirmCounterSale`,
  `registerReturn`, `listDeliveries`, `listGoodsReceipts`, `listReturns`,
  `getSaleFulfillmentProgress`, `getPurchaseFulfillmentProgress`), obligaciones
  (`listObligationsByInvoice`, `listObligations`), integración contable
  (`setAccountingMapping`, `recordPostingSuccess`, `recordPostingFailure`, `retryPosting`,
  `getPostingJob`, `getPostingDispatch`, `listPostingJobs`) y fiscal (`setFiscalSetting`,
  `markFiscalRequesting`, `recordFiscalAuthorization`, `recordFiscalRejection`,
  `processFiscalOperation`, `getFiscalStatus`, `listFiscalOperations`, `getFiscalSetting`,
  `listFiscalSettings`). Las consultas conservan filtros y paginación keyset.
- Las clases estáticas `*Commands`/`*Queries` se mantienen como API de bajo nivel para código
  interno, tests y hosts que ya pasan sus stores explícitamente; no reemplazan la fachada.

```ts
import { Billing, CompanyScope } from "@pazos-dev/billing-core";

const billing = new Billing(db, {
  scope: CompanyScope.from({ companyId: "company-a", actorId: "user-1" }),
  clock,
  stock,
  fiscal,
});
const quote = await billing.createQuote(dto);
const sale = await billing.convertQuote({ quoteId: quote.id, saleId: "sale-1" });
const issued = await billing.issueInvoice("inv-1", {
  idempotencyKey: "issue-1",
  paymentPlan: { dueDate: "2026-04-01" },
});
```

El adaptador PostgreSQL expone `BillingDb` (con `connect(config)` y `fromSession(session)`),
`PgSession`, `PgUnitOfWork`, `runBillingMigrations`, `rollbackLastBillingMigration`,
`loadBillingMigrations`, `BillingMigrationError`, `BillingPostgresError` y los codecs
`encodeMinorUnits`/`decodeMinorUnits`/`encodeDecimal`/`decodeDecimal`.

### Ejemplos

Cálculo comercial exacto (sin persistencia):

```ts
import { CommercialCalculation, RoundingPolicy } from "@pazos-dev/billing-core";
import { Currency, Decimal, Money } from "@pazos-dev/money";

const currency = Currency.create("UYU", 2);
const calculation = CommercialCalculation.calculate({
  currency,
  pricesIncludeTaxes: false,
  roundingPolicy: new RoundingPolicy({ mode: "HALF_UP", taxTiming: "per-line" }),
  lines: [
    {
      lineId: "l1",
      kind: "service",
      sellableId: "svc-1",
      quantity: Decimal.fromDecimal("2"),
      unitPrice: {
        kind: "reference",
        source: "list",
        referenceId: "list-1",
        referencePrice: Money.fromDecimal("100.00", currency),
      },
      taxes: [
        {
          status: "taxed",
          definition: {
            taxDefinitionId: "iva-22",
            code: "IVA22",
            name: "IVA 22%",
            rate: Decimal.fromDecimal("0.22"),
            purchaseTreatment: "credit",
          },
        },
      ],
    },
  ],
});
```

Unidad de trabajo en PostgreSQL con contexto de empresa:

```ts
import { CompanyScope } from "@pazos-dev/billing-core";
import { BillingDb, runBillingMigrations } from "@pazos-dev/billing-postgres";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await runBillingMigrations(pool);
const db = BillingDb.connect(process.env.DATABASE_URL!);

const scope = CompanyScope.from({ companyId: "company-a", actorId: "user-1" });
const result = await db.unitOfWork.run(scope, async () => {
  // Dentro de la transacción: db.saleReader, db.saleWriter, db.invoiceReader,
  // db.outbox, db.inbox, db.idempotency, etc. ya operan con app.company_id fijado.
  return null;
});
await db.close();
await pool.end();
```

Los comandos CQRS son métodos estáticos explícitos, por ejemplo
`SaleCommands.confirm(db.saleReader, db.saleWriter, db.roundingPolicies, dto, options)` o
`InvoiceCommands.issueInvoice(...)`; las consultas (`SaleQueries`, `InvoiceQueries`,
`FulfillmentQueries`, `ObligationQueries`, `NoteQueries`, `IntegrationQueries`, `FiscalQueries`)
usan paginación keyset. Cada tarea dejó ejemplos ejecutables en las suites de
`packages/core/tests` y `packages/postgres/tests`.

## 2. Errores

Todos los errores de dominio/aplicación extienden `DomainError` o `ApplicationError` (que a su vez
extiende `DomainError`) y llevan un nombre estable en inglés con constructores nombrados por
concepto. Las bases de datos traducen fallas propias a `BillingPostgresError` o
`BillingMigrationError`.

| Familia | Errores representativos | Cuándo |
| --- | --- | --- |
| Contexto/ventana | `CompanyScopeError`, `ValidityWindowError` | Ámbito vacío o incompatible; vigencia inválida o solapada. |
| Cálculo/configuración | `CommercialCalculationError`, `TaxDefinitionError`, `RoundingPolicySettingError` | Líneas, monedas, impuestos, descuentos, overflow BigInt/Decimal o políticas inválidas. |
| Ventas/compras | `QuoteError`, `SaleError`, `PurchaseError`, `PartySnapshotError` | Transiciones, revisión optimista, vencimiento, snapshots, duplicados. |
| Facturación/notas | `InvoiceError`, `DocumentSeriesError`, `NoteError` | Series/numeración, fuentes agotadas, comprobantes duplicados, límites de crédito, inmutabilidad. |
| Cumplimiento | `FulfillmentError`, `StockError` | Sobreentrega/sobrerrecepción/sobredevolución, cantidades, conflictos de reserva/consumo (`InsufficientAvailableStockError`, `InsufficientStockError`, `InvalidReservationTransitionError`, `ReservationSelectionAmbiguousError`, `ReservationConsumptionConflictError`). |
| Obligaciones | `ObligationError` | Plan de cuotas inválido o importes inconsistentes. |
| Integración contable | `IntegrationError` | Mapeo incompleto, transiciones de posteo inválidas (`InvalidPostingTransitionError`), identidad de hecho inválida (`InvalidPostingFactIdentityError`), asientos desbalanceados. |
| Fiscal | `FiscalError` | Estados/transiciones, numeración externa duplicada, evidencia inválida. |
| Durabilidad | `IdempotencyError`, `OutboxError`, `PaginationError` | Claim/resultado idempotente inválido, payload de outbox sin `payloadVersion` positivo, cursores keyset inválidos. |
| Adaptador | `BillingPostgresError`, `BillingMigrationError` | Violación de constraints/RLS, archivo de migración inválido o checksum divergente. |

Regla operativa: no se capturan errores de dominio para continuar como si hubiera éxito; los
replays idempotentes devuelven el resultado almacenado o fallan con el error de contrato. Los
errores de validación no dejan efectos parciales porque la escritura ocurre dentro de la UoW.

## 3. Idempotencia y unidad de trabajo

- `PgSession.transaction(scope, work)` fija `app.company_id` de forma transaccional, hace
  `BEGIN`/`COMMIT` y revierte completo si `work` lanza. Una transacción anidada con el mismo ámbito
  se une a la exterior; con otro ámbito lanza `CompanyScopeError.mismatch`.
- `IdempotencyStore` persiste claves `(company_id, scope, operation, key)` con fingerprint de
  request, estado `in_progress`/`completed`, `claim_id`, `operation_id`, resultado y vencimiento
  (30 días por defecto). La emisión de facturas usa scope/operación `issue-invoice`; el replay con
  el mismo fingerprint devuelve el resultado y un fingerprint distinto es conflicto.
- Las operaciones de negocio y sus mensajes de outbox se escriben en la misma UoW. No hay
  operaciones de negocio fuera de una UoW.

## 4. Outbox, inbox y runbook de reconciliación

### Catálogo de mensajes (todos `payloadVersion: 1`)

| Tópico | Clave de idempotencia | Origen |
| --- | --- | --- |
| `billing.delivery-completed` | `delivery:<deliveryId>:completed` | Registro de entrega. |
| `billing.goods-received` | `goods-receipt:<receiptId>:received` | Registro de recepción de compra. |
| `billing.return-completed` | `return:<returnId>:completed` | Registro de devolución. |
| `billing.cost-recorded` | `goods-receipt:<receiptId>:cost-recorded`, `return:<returnId>:cost-recorded`, `note:<noteId>:cost-recorded` | Ajustes de costo para Valuation. |
| `billing.invoice-issued` | `invoice:<invoiceId>:issued` | Emisión de factura de venta. |
| `billing.purchase-invoice-registered` | `invoice:<invoiceId>:registered` | Registro de factura de compra. |
| `billing.credit-note-issued` / `billing.debit-note-issued` | `credit-note:<noteId>:issued` / `debit-note:<noteId>:issued` | Emisión de notas de venta/compra. |
| `billing.posting-requested` | `posting:<factId>:attempt:<attempt>` | Un job de posteo por hecho económico (facturas y notas). |
| `billing.fiscal-authorization-requested` | `fiscal:<documentId>:requested` | Operación fiscal requerida por configuración. |
| `billing.warranty-grant-requested` | `warranty:<eventKind>:<factId>:<sourceLineId>[:<unitId>]` | Entrega producto/servicio, recepción o devolución; nunca por emitir factura. `eventKind`: `product-delivery`, `service-delivery`, `goods-receipt`, `customer-return`, `supplier-return`. |

Las claves son estables por hecho lógico y permiten deduplicar aunque el worker reintente o el
resultado de una entrega sea desconocido. El payload incluye `payloadVersion: 1` obligatorio
(check en `outbox_message`).

### Modelo de coordinación

- `outbox_message` guarda el hecho emitido (`producer`, `id`, `company_id`, `topic`,
  `aggregate_id`, `payload`, `idempotency_key`, estado). `outbox_delivery` representa un
  destinatario por mensaje (`consumer`) con estado `pending`/`processing`/`done`/`failed`,
  `attempts`, `available_at`, lease (`locked_by`, `locked_until`, `claim_id`) y `last_error`.
- El coordinador del host, autenticado con el rol `erp_outbox_coordinator` (sin `BYPASSRLS`, con
  `SELECT/INSERT/UPDATE` sólo en las dos tablas de outbox), reclama lotes con `claim` (lease y
  `claim_id`), renueva leases con `renewLease`, marca entregas con `markDone`, registra fallas con
  `markFailed` (incrementa intentos y `available_at` para backoff) y reencola con `requeue`.
- `inbox_message` registra `(company_id, producer, consumer, message_id)` ya procesados: el
  consumidor debe insertar la clave de inbox en la misma UoW que su efecto de negocio y tratar un
  conflicto como duplicado ya aplicado. La entrega es at-least-once; el efecto lógico es único.
- **Despliegue separado**: el envío físico desde outbox hacia los consumidores externos es
  responsabilidad del host y todavía **no está cableado** como servicio de despliegue en Billing.
  Los stores y contratos están implementados y probados; el worker del host debe conectar el
  claim/entrega/ack con esas operaciones.

### Procedimiento operativo

1. **Evitar duplicados al emitir**: toda operación de negocio escribe el hecho y el mensaje de
   outbox en la misma transacción; si la transacción falla no queda ni hecho ni mensaje.
2. **Reclamar**: usar lotes acotados y lease mayor que el tiempo de entrega esperado; nunca
   procesar dos veces con el mismo `claim_id` como si fueran hechos distintos.
3. **Entregar/consumir**: el consumidor deduplica por inbox dentro de su propia UoW. Un timeout de
   red no autoriza a asumir fallo del consumidor: el resultado es desconocido.
4. **Confirmar o fallar**: `markDone` sólo con acuse confirmado; `markFailed` con error
   clasificado y reintento programado respetando `attempts`/`available_at`. Si el lease expiró, el
   mensaje puede volver a reclamarse; el consumidor lo absorberá por inbox.
5. **Reconciliar resultados desconocidos**: consultar el estado actual del mensaje/entrega o del
   recurso (por ejemplo, operación fiscal o job de posteo) antes de reintentar. No recrear efectos
   ni asientos con identidades nuevas. Las claves de idempotencia y los ids de hecho son la
   referencia estable: para posteo, `factId = <documentKind>:<documentId>`; para fiscal,
   `operationId = documentId`.
6. **No borrar** mensajes/entregas manualmente para "destrabar": usar `requeue`/`markFailed` o
   liberar el lease vencido según contrato, dejando evidencia del motivo.

### Posteo contable (Contabilidad)

- Un `PostingJob` por hecho económico (facturas y notas de venta/compra), con líneas balanceadas
  exactas, `AccountingMapping` por empresa (`ledgerId`, `journalId`, cuentas por rol) y
  `periodId` provisto por el host/Contabilidad. Los roles son `accounts-receivable`,
  `sales-revenue`, `output-tax`, `accounts-payable`, `purchase-cost`, `input-tax`.
- El worker obtiene el despacho con `IntegrationQueries.getPostingDispatch` usando el `factId`
  compuesto (`<documentKind>:<documentId>`, el que viaja en el payload del outbox) y el outbox
  `billing.posting-requested`. Al confirmar éxito se llama
  `IntegrationCommands.recordPostingSuccess`; un fallo clasificado se registra con
  `recordPostingFailure` y se reintenta con `retryPosting` (transición `failed → pending`, nueva
  clave de outbox por intento). `recordPostingSuccess`/`Failure` y la clave contable estable
  (`entryId` = `factId`) evitan asientos duplicados.
- Nota conocida: `retryPosting` sobre un job que ya está `pending` lanza
  `InvalidPostingTransitionError`; el reconciliador debe consultar el estado antes de reintentar.
- Las notas de crédito/débito y recepciones/devoluciones no generan asientos por sí mismos salvo
  los jobs de factura/nota que correspondan; entrega/recepción/devolución sin nota no generan
  asiento.

### Fiscal (DGI/CFE)

- `FiscalPort.requestIssue`/`query` con `operationId = documentId`; el adaptador debe ser
  idempotente por `operationId`. Un timeout de `requestIssue` deja resultado desconocido y se
  trata como `pending`, nunca como rechazo.
- La configuración `fiscal_settings` por empresa/tipo define si se requiere autorización (default
  `not-required`). Cuando se requiere, la emisión crea `FiscalOperation` en estado `pending` y el
  outbox `billing.fiscal-authorization-requested` en la misma UoW.
- Worker: `markFiscalRequesting`, invocar `requestIssue`/`query`; con respuesta
  `authorized` llamar `recordFiscalAuthorization` (asigna `fiscalNumber` y número externo una sola
  vez), con `rejected` llamar `recordFiscalRejection`. Antes de reintentar un envío pendiente se
  consulta `query`; un rechazo no modifica los ejes comercial ni contable. La evidencia JSONB no
  guarda secretos. El adaptador real DGI/CFE queda para T12/host.

### Garantías (Warranty)

- Los hechos se emiten al registrar entrega (producto o servicio), recepción de compra o
  devolución, en la misma UoW, con clave estable por hecho/línea/unidad; la emisión de facturas
  (parcial o consolidada) no emite eventos. El consumidor Warranty deduplica por inbox y suma
  cobertura por parciales; extensión/reemplazo de garantías pertenece a Warranty.

## 5. Fronteras de integración (verificadas solo por contrato)

Las siguientes integraciones se validan con dobles funcionales y contrato, no con el motor real:

- **Inventory**: `StockPort` implementado por el host en la misma sesión/UoW (`fromSession`); el
  adaptador real sobre tablas de Inventory queda para la integración host/Inventory.
- **Contabilidad**: los asientos, períodos y libros reales pertenecen a Contabilidad/host.
- **Treasury**: obligaciones y correcciones persistidas; cobros, pagos, imputaciones y saldos son
  de Treasury.
- **Valuation**: `billing.cost-recorded` transporta costo/desglose; valoración y COGS son de
  Valuation.
- **Warranty**: `billing.warranty-grant-requested` es el contrato durable; garantías otorgadas,
  reclamos y resoluciones viven en Warranty.
- **DGI/CFE**: `FiscalPort` y worker probados con fake funcional; adaptador real en T12/host.
- **Host worker**: coordinador durable de outbox/inbox, lease y reintentos según contrato; su
  servicio de proceso y el envío físico quedan en el host.

## 6. Operación de tests y benchmarks

- Tests core (sin base): `pnpm --filter @pazos-dev/billing-core run test`.
- Tests PostgreSQL (base temporal real): `pnpm --filter @pazos-dev/billing-postgres run test`;
  `BILLING_TEST_DATABASE_URL` apunta a un servidor administrativo o se levanta un clúster
  descartable en `tmpdir` (requiere `initdb`/`pg_ctl`). El harness crea base y rol de aplicación
  temporales y los elimina al terminar.
- Benchmarks: ver [`../bench/README.md`](../bench/README.md),
  [`../bench/results/2026-12-23-03a59c9.md`](../bench/results/2026-12-23-03a59c9.md) (perfil full) y
  [`../bench/results/2026-12-23-86afbc1.md`](../bench/results/2026-12-23-86afbc1.md) (perfil
  `stress`, escenario `pg-stress-mixed` de carga mixta concurrente por duración); no fijan umbrales
  ni SLO y no forman parte de `pnpm check`.
