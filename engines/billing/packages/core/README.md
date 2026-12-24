# @pazos-dev/billing-core

Núcleo embebible del motor comercial Billing: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. Todo importe, tasa y reparto usa `@pazos-dev/money`.

Módulos de aplicación/dominio: `sales` (Quote/Sale), `purchases` (Purchase), `invoicing`
(Invoice, DocumentSeries, notas, impuestos, cálculo), `fulfillment` (Delivery, GoodsReceipt, Return,
`StockPort`), `obligations` (PaymentObligation/PaymentPlan), `integration` (PostingJob,
AccountingMapping) y `fiscal` (FiscalPort, FiscalOperation), más `shared` (CompanyScope, UoW,
idempotencia, outbox, inbox y paginación keyset).

Superficie principal:

- Clase de invocación: `Billing` (con `BillingDeps` y `BillingOptions`) agrupa todos los comandos
  y consultas públicos en una instancia acotada a `CompanyScope`; cada método corre en la UoW.
- Contexto y errores base: `CompanyScope`, `DomainError`, `ApplicationError`, `ValidityWindow`.
- Cálculo exacto: `CommercialCalculation`, `RoundingPolicy`, `PriceSnapshot`, `TaxDefinition`,
  `RoundingPolicySetting` y puertos de configuración.
- Identidad contable: `postingFactId(documentKind, documentId)` = `<documentKind>:<documentId>`
  usada por `PostingJob`/`PostingJobBuilder` para evitar colisiones entre tipos de documento.
- Agregados, comandos y consultas: `Quote`/`Sale`/`Purchase`/`Invoice`/`Note`/`Delivery`/
  `GoodsReceipt`/`Return`/`PaymentObligation`/`PostingJob`/`FiscalOperation` con sus clases
  `*Commands`/`*Queries` y errores por concepto.
- Puertos durables: `StockPort`, `FiscalPort`, `IdempotencyStore`, `OutboxStore`, `InboxStore`,
  `UnitOfWork`.

Los tests viven en `tests/` (`node:test`, sin mocks) y fijan la superficie pública en
`tests/public-api.test.mjs`. El contrato completo, errores y runbooks están en
[`docs/operaciones.md`](../../docs/operaciones.md); el hub del motor, en el
[README de Billing](../../README.md).
