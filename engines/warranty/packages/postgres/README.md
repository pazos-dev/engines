# @pazos-dev/warranty-postgres

Adaptador PostgreSQL del motor de garantías Warranty. En T10.1 es sólo un scaffold: todavía no hay
schema `warranty`, migraciones, SQL, política RLS, sesión/UoW ni repositorios.

- Dependencias autorizadas: `@pazos-dev/warranty-core` y `pg`.
- El schema, las migraciones versionadas (`migrations/NNNN_nombre.{up,down}.sql`), la RLS con
  `app.company_id` transaccional y los stores se implementan en las tasks de persistencia del
  [plan](../../odd/tasks/warranty.md). No se crean tablas ni SQL en T10.1.

## Tests

El runner actual ejecuta `node:test` sobre `dist/` sin base de datos
(`tests/public-api.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/warranty-postgres run build
pnpm --filter @pazos-dev/warranty-postgres run test
```

Cuando existan migraciones y stores, las pruebas de persistencia correrán contra PostgreSQL real con
rol de aplicación sin `BYPASSRLS`, conforme a `docs/multiempresa.md` y `docs/migraciones.md`. El hub
del motor está en el [README de Warranty](../../README.md).
