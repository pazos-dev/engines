# @pazos-dev/party-postgres

Adaptador PostgreSQL del motor de terceros: `PostgresPartyRepository` (ámbito por `CompanyScope` con
`app.company_id` por transacción y RLS forzada), `runPartyMigrations`, `rollbackLastPartyMigration` y
los archivos de migración en `migrations/`.

El esquema, los roles y el procedimiento de verificación están en la [README del motor](../../README.md)
y el [plan](../../../odd/tasks/party.md).
