# @pazos-dev/billing-core

Núcleo embebible del motor comercial Billing: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. Todo importe, tasa y reparto usa `@pazos-dev/money`.

En T5.2 el paquete expone el contexto multiempresa y los contratos de los primitivos durables:

- `CompanyScope` (empresa opaca y actor opcional, inmutable) con `CompanyScopeError`.
- `DomainError` / `ApplicationError` como raíces de errores del core.
- `UnitOfWork` acotado por `CompanyScope`.
- Puertos y errores de `IdempotencyStore`, `OutboxStore` e `InboxStore`.

En T5.3 incorpora el cálculo comercial exacto y la configuración tributaria:

- `CommercialCalculation` con líneas tipadas (`product`, `service`, `manual-service`, `charge`),
  cantidades `Decimal`, precios con snapshot (`PriceSnapshot`), descuentos por línea y globales
  repartidos con `Money.allocate`, impuestos inclusivos/exclusivos, tratamientos `taxed`/`exempt`/
  `notSubject`, conversión explícita con `ExchangeRate` y política de redondeo congelada.
- `RoundingPolicy` (`HALF_UP`/`HALF_EVEN`/`DOWN` y `per-line`/`per-tax`, defaults `HALF_UP` +
  `per-line`), `ValidityWindow` con vigencia `[from, until)` y errores `CommercialCalculationError`,
  `ValidityWindowError`.
- Configuración versionada por empresa: `TaxDefinition`, `RoundingPolicySetting` y sus errores, más
  los puertos `TaxDefinitionStore` y `RoundingPolicyStore` en aplicación.

En T5.8 incorpora el cumplimiento físico coordinado con Inventory mediante contrato:

- `StockPort` (`reserve`, `confirm`, `release`, `consume`, `receive`) con la semántica documentada de
  Inventory: referencia opaca de demanda, cantidades enteras positivas, reservas parciales, lotes
  explícitos o FIFO y errores `InsufficientAvailableStockError`, `InsufficientStockError`,
  `InvalidReservationTransitionError`, `ReservationSelectionAmbiguousError`,
  `ReservationConsumptionConflictError` agrupados en `StockError`.
- `Delivery` / `DeliveryLine` hacia líneas de `Sale`, con lotes explícitos opcionales y validación de
  cantidades enteras positivas; `FulfillmentCommands` confirma ventas con política
  `reserve`/`backorder` (default `reserve`), libera reservas, registra entregas parciales con outbox
  `billing.delivery-completed` en la misma UoW y coordina la venta de mostrador idempotente.
- `FulfillmentQueries` expone el listado keyset de entregas y el progreso derivado por venta/línea
  (`pending`/`partial`/`complete`), sin estados editables.

`tests/public-api.test.mjs` fija la superficie pública. Los comandos y consultas comerciales llegan
en las tasks T5.4+ del [plan](../../odd/tasks/billing.md).

El contrato completo, las decisiones aprobadas y los módulos previstos están en la
[README del motor](../../README.md).
