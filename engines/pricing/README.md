# Pricing — motor de precios

Motor de precios multiempresa del ERP modular: asocia precios por unidad vendible (`sellableId`
opaco) y por lista comercial, sin acoplarse a Catálogo, Party ni Billing. Todo importe usa el kernel
`@pazos-dev/money`.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/pricing-core` | `packages/core` | Dominio de listas, precios y ofertas, comandos, consultas y adaptador en memoria |
| `@pazos-dev/pricing-postgres` | `packages/postgres` | Schema `pricing`, migraciones versionadas, RLS y adaptador PostgreSQL |

## Plan y especificaciones

- Plan de la tarea: [`odd/tasks/pricing.md`](odd/tasks/pricing.md) (spec S4 del plan maestro).
- Contratos transversales: [`docs/multiempresa.md`](../../docs/multiempresa.md),
  [`docs/migraciones.md`](../../docs/migraciones.md),
  [`docs/idempotencia.md`](../../docs/idempotencia.md).
- Estándar de ingeniería: [`docs/engineering-standard.md`](../../docs/engineering-standard.md).

## Gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier
```
