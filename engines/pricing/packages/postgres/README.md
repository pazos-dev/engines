# @pazos-dev/pricing-postgres

Adaptador PostgreSQL del motor de precios: schema `pricing` con migraciones versionadas, RLS forzada,
constraints de exclusión e idempotencia. Usa `@pazos-dev/pricing-core` y `@pazos-dev/money`.

Exporta desde la raíz:

- **`PostgresPricingRepository`**: implementa `PricingStore` para un `PricingCompanyScope`. Con un
  `Pool`, cada unidad de trabajo abre una transacción y fija `app.company_id` de forma
  transacción-local; `PostgresPricingRepository.onTransaction(client, scope)` se suma a una
  transacción del host con savepoint por unidad de trabajo y exige que el contexto ya coincida.
  Los cambios de lista leen la fila con `for update` cuando el comando lo pide
  (`findById(id, { forUpdate: true })`), de modo que renombrar y desactivar en paralelo conservan
  ambos efectos. `findOverlapping` filtra por empresa, ámbito y moneda y usa
  `validity && tstzrange(from, to, '[)')`; `closeOpen(id, validTo)` solo actualiza `valid_to` en una
  fila abierta y devuelve `false` si no existe o ya estaba cerrada. Las violaciones de exclusión
  SQL (`23P01`) se traducen a `OverlappingValidityError` (`OVERLAPPING_VALIDITY`).
- **Migraciones**: `loadPricingMigrations(directory?)` lee `NNNN_<nombre>.{up,down}.sql` y calcula
  el checksum SHA-256 del `up`; `runPricingMigrations(pool, { appliedBy? })` aplica pendientes con
  bloqueo consultivo, verificación de checksums y una transacción por migración, y devuelve
  `{ applied }`; `rollbackLastPricingMigration(pool)` revierte la última (desarrollo/tests) y
  devuelve su versión o `null`. La migración inicial `0001_init` crea `btree_gist`, las tablas
  `pricing.price_lists`, `pricing.price_entries`, `pricing.offers`,
  `pricing.idempotency_keys` y `pricing.schema_migrations`, las columnas generadas `validity
  tstzrange [from, to)`, las exclusiones `price_entries_validity_exclusion` y
  `offers_validity_exclusion`, las FK compuestas multiempresa, los índices de resolución/historial
  y RLS `ENABLE` + `FORCE` con la política `tenant_isolation` en las cuatro tablas de negocio.
  `0002_amount_numeric` migra `amount_minor_units` de `bigint` a `numeric` (conservando filas, sin
  reescribir la `0001` ya aplicada) con check de entero no negativo canónico: acepta importes de
  `Money.minorUnits` por encima de `2^63-1`, se escribe como string y se lee con `BigInt(...)`
  directamente, sin pasar por `number`.
- **`PricingPostgresError`**: errores propios con `name` `InvalidCompanyScopeError`,
  `PricingMigrationError` o `InvalidPricingRowError` (sin `code`).
- **`PricingCompanyScope`** (tipo reexportado desde el core).

Los archivos de migración viven en `migrations/`. Los tests corren contra PostgreSQL real con
`scripts/run-tests.mjs`: sin `PRICING_TEST_DATABASE_URL` levantan un cluster descartable en
`tmpdir`; si la variable está definida se usa como servidor administrativo para crear y borrar una
base temporal `pricing_test_<hex>`. El soporte de tests prepara por base un rol de aplicación
`pricing_app_<hex>` sin `BYPASSRLS` con password efímero y lo borra al terminar; cada archivo parte
el schema `pricing` desde cero con las migraciones del paquete.

El modelo completo, el esquema, los errores, el contrato de idempotencia y la relación con el
borrador anterior están en la [README del motor](../../README.md) y en el
[plan](../../odd/tasks/pricing.md).
