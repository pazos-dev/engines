# Party — motor de terceros

Motor de terceros (`customer` / `supplier`) multiempresa del ERP modular. No usa Money ni conoce
precios, facturación o permisos: recibe `CompanyScope` del host y expone IDs opacos y snapshots para
documentos.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/party-core` | `packages/core` | Dominio `Party`, comandos, consultas, puerto `PartyRepository` y adaptador en memoria |
| `@pazos-dev/party-postgres` | `packages/postgres` | Schema `party`, migraciones versionadas, RLS y repositorio PostgreSQL |

## Plan y especificaciones

- Plan de la tarea: [`odd/tasks/party.md`](odd/tasks/party.md) (specs S2 y S3 del plan maestro).
- Contratos transversales: [`docs/multiempresa.md`](../../docs/multiempresa.md),
  [`docs/migraciones.md`](../../docs/migraciones.md).
- Estándar de ingeniería: [`docs/engineering-standard.md`](../../docs/engineering-standard.md).

## Gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier
```

Tests de Postgres usan una base real: `PARTY_TEST_DATABASE_URL` (o `DATABASE_URL`) y, si no están,
`postgresql://postgres:postgres@127.0.0.1:5432/postgres`.
