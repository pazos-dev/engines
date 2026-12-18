# @pazos-dev/party-postgres

Adaptador PostgreSQL del motor de terceros: `PostgresPartyRepository` (ámbito por `CompanyScope` con
`app.company_id` por transacción y RLS forzada; `onTransaction(client, scope)` para sumarse a una
transacción que abre y cierra el host sin fijar el contexto), `runPartyMigrations` y
`rollbackLastPartyMigration` (seguro sin migraciones aplicadas) y los archivos de migración en
`migrations/`. Los tests usan una base descartable (`scripts/ensure-test-database.mjs`).

El esquema, los roles y el procedimiento de verificación están en la [README del motor](../../README.md)
y el [plan](../../../odd/tasks/party.md).
