# @pazos-dev/billing-postgres

Adaptador PostgreSQL del motor comercial Billing: schema `billing` con migraciones versionadas
`0001_init`…`0012_warranty_facts`, RLS `ENABLE`+`FORCE` con `app.company_id` transaccional,
sesión/transacción compartida (`BillingDb`, `PgSession`, `PgUnitOfWork`), stores por módulo y
helpers exactos de persistencia de Money/Decimal. Usa `@pazos-dev/billing-core` y
`@pazos-dev/money`.

## Migraciones y esquema

Las migraciones viven en `migrations/NNNN_nombre.{up,down}.sql`. `runBillingMigrations` aplica las
pendientes con lock consultivo y checksum SHA-256 en `billing.schema_migrations`;
`rollbackLastBillingMigration` revierte la última (desarrollo/tests). El detalle de tablas, RLS,
triggers, rol `erp_outbox_coordinator` y notas de `0012.down` está en
[`docs/schema.md`](../../docs/schema.md).

## Superficie

`BillingDb.connect(config)` / `BillingDb.fromSession(session)` exponen el facade con stores de:
configuración, ventas, compras, facturación/series/notas, obligaciones, cumplimiento
(`delivery`, `goodsReceipt`, `return`), posteo contable, fiscal, idempotencia, outbox e inbox. Cada
operación de negocio corre dentro de una UoW con `CompanyScope`; las transacciones anidadas con el
mismo ámbito se unen y las de otro ámbito fallan con `CompanyScopeError.mismatch`.

## Tests

Corren contra PostgreSQL real (`pnpm --filter @pazos-dev/billing-postgres run test`). Con
`BILLING_TEST_DATABASE_URL` usan ese servidor sólo para crear una base temporal `billing_test_*`; sin
la variable levantan un clúster descartable en `tmpdir` con un puerto libre (requiere `initdb` y
`pg_ctl` en el `PATH`). La base temporal y el rol de aplicación único se eliminan al terminar.

El contrato completo y los runbooks de outbox/posteo/fiscal están en
[`docs/operaciones.md`](../../docs/operaciones.md); el hub del motor, en el
[README de Billing](../../README.md).
