# @pazos-dev/billing-postgres

Adaptador PostgreSQL del motor comercial Billing: schema `billing` con migraciones versionadas, RLS
forzada, sesión/transacción compartida (`BillingDb`, `PgSession`, `PgUnitOfWork`), primitivos durables
de idempotencia/outbox/inbox y helpers exactos de persistencia de Money/Decimal. Usa
`@pazos-dev/billing-core` y `@pazos-dev/money`.

## Migraciones

Las migraciones viven en `migrations/NNNN_nombre.{up,down}.sql`. `runBillingMigrations` aplica las
pendientes con bloqueo consultivo y checksum SHA-256 en `billing.schema_migrations`;
`rollbackLastBillingMigration` revierte la última en desarrollo/tests. La migración `0001_init`
crea `billing.idempotency_keys`, `billing.outbox_message`, `billing.outbox_delivery`,
`billing.inbox_message`, sus claves compuestas, RLS `ENABLE` + `FORCE` y la política del rol
`erp_outbox_coordinator` (sin privilegios ni `BYPASSRLS`). La migración `0002_configuration` agrega
`billing.tax_definitions` (versiones inmutables con vigencia `[valid_from, valid_until)` y
tratamiento de compra `credit`/`cost`) y `billing.rounding_policies` (modo y momento de impuesto por
tipo de documento), ambas con PK/unique compuestas por empresa y RLS forzada.

Las migraciones `0003_quotes_sales`, `0004_purchases`, `0005_invoices_series` y
`0006_invoice_issuance_obligations` agregan ventas, compras, facturación y obligaciones; la migración
`0007_fulfillment` crea `billing.deliveries`, `billing.delivery_lines` y
`billing.sale_line_delivery_totals` con PK/FK compuestas por empresa, checks de cantidades enteras
positivas, RLS forzada y acumulados bloqueados junto con la fila de venta para impedir sobreentrega.

Sobre `BillingDb` se exponen `taxDefinitions`, `roundingPolicies`, `deliveryReader` y
`deliveryWriter`, que implementan los puertos del core con contexto de empresa por transacción. El
registro de una entrega bloquea la venta, valida el remanente acumulado, persiste entrega y líneas y
comparte la transacción con el consumo de existencias y el outbox.

## Tests

Los tests corren contra PostgreSQL real (`pnpm --filter @pazos-dev/billing-postgres run test`). Con
`BILLING_TEST_DATABASE_URL` usan ese servidor solo para crear una base temporal `billing_test_*`; sin
la variable levantan un cluster descartable en `tmpdir` con un puerto libre (requiere `initdb` y
`pg_ctl` en el `PATH`). La base temporal y el rol de aplicación único se eliminan al terminar.

El contrato completo, el esquema previsto y las decisiones aprobadas están en la
[README del motor](../../README.md).
