# @pazos-dev/pricing-postgres

Adaptador PostgreSQL del motor de precios: schema `pricing` con migraciones versionadas, RLS forzada
y adaptador de persistencia con idempotencia.

Expone `PostgresPricingRepository` (implementa `PricingStore` con unidad de trabajo por empresa y
`app.company_id` transaccional; `onTransaction(client, scope)` se suma a una transacción del host),
`loadPricingMigrations`, `runPricingMigrations`, `rollbackLastPricingMigration` y
`PricingPostgresError`. Los archivos de migración viven en `migrations/` y los tests usan una base
descartable (`scripts/ensure-test-database.mjs`).

El modelo completo, los errores y el esquema están en la [README del motor](../../README.md) y el
[plan](../../odd/tasks/pricing.md).
