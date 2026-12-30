# Valuation — motor de valoración y costos

Motor de valoración y costos multiempresa del ERP modular: separa el costo de compra de la valoración
del inventario, administra la configuración de método (promedio ponderado o FIFO), las capas y el
estado de costo, el costo de ventas y los ajustes append-only. No maneja cantidades físicas ni
movimientos (Inventory), precios de venta, compras o facturación (Billing), asientos contables
(Contabilidad) ni márgenes e informes (host/Reporting): el host coordina Billing e Inventory por
identificadores opacos y Valuation expone el costo de ventas como dato para que el host pida el
asiento correspondiente.

El diseño consolidado, las cinco decisiones aprobadas (DV1–DV5), las specs y las tasks T7.1–T7.5
viven en [`odd/tasks/valuation.md`](odd/tasks/valuation.md).

## Estado del scaffold (T7.1)

T7.1 crea únicamente la estructura publicable del motor: los paquetes `core` y `postgres`, sus
barriles vacíos, la skill local de ingeniería pragmática, este README y la documentación mínima del
motor. **No hay todavía** dominio, puertos, errores, schema, migraciones, SQL, stores ni adaptadores
en memoria; esos contratos se implementan y documentan en las tasks siguientes (T7.2+ para dominio de
costeo, T7.3+ para aplicación y adaptador en memoria, T7.4+ para persistencia y T7.5 para la
documentación final).

Los tests actuales sólo fijan que la superficie de runtime de ambos paquetes arranca vacía. No
requieren PostgreSQL.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/valuation-core` | `packages/core` | Núcleo embebible: dominio puro y aplicación CQRS, sin framework, I/O ni base de datos |
| `@pazos-dev/valuation-postgres` | `packages/postgres` | Adaptador PostgreSQL con schema `valuation`, migraciones versionadas, RLS y repositorios (task futura) |

`@pazos-dev/valuation-core` depende de `@pazos-dev/money` para importes totales (`Money`) y costos
unitarios/cantidades exactas (`Decimal`); `@pazos-dev/valuation-postgres` depende del core y de `pg`.

## Decisiones aprobadas (DV1–DV5)

| ID | Decisión |
| --- | --- |
| DV1 | Promedio ponderado por defecto con override opcional por depósito (`weighted-average` / `fifo`) y capas/estado por empresa/depósito/artículo |
| DV2 | Rechazo de stock negativo y fechas retroactivas con error nombrado, sin recálculo histórico |
| DV3 | Moneda funcional por empresa; conversión al registrarse con `ExchangeRate` del kernel y cotización congelada en el evento |
| DV4 | Ajustes de costo append-only con motivo y fecha; período cerrado opcional rechaza ajustes que lo tocan |
| DV5 | Costo de ventas expuesto por consulta período/empresa y por outbox versionado en la misma UoW del hecho |

El detalle de cada decisión, los límites y los criterios de aceptación por task están en el
[plan](odd/tasks/valuation.md); este scaffold no anticipa esas decisiones.

## Contratos transversales

- [`docs/engineering-standard.md`](../../docs/engineering-standard.md) — estándar de ingeniería y
  reglas de escritura obligatorias.
- [`docs/multiempresa.md`](../../docs/multiempresa.md) — `CompanyScope`, pool compartido y RLS con
  `app.company_id` transaccional.
- [`docs/migraciones.md`](../../docs/migraciones.md) — migraciones `NNNN_nombre.{up,down}.sql`,
  checksum, bloqueo consultivo y verificación.
- [`docs/idempotencia.md`](../../docs/idempotencia.md) — claves idempotentes, fingerprint canónico,
  concurrencia, replay y retención.
- [`docs/outbox-inbox.md`](../../docs/outbox-inbox.md) — outbox transaccional, inbox, lease y
  coordinación durable del host.

## Skill local

La skill obligatoria adaptada del estándar pragmático v3.0 vive en
[`.agents/skills/pragmatic-engineering/SKILL.md`](.agents/skills/pragmatic-engineering/SKILL.md), con
sus referencias de capa, pruebas, reglas y checklist.

## Tests y gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier (no incluye Markdown)
```

Para correr solo los paquetes de Valuation (el core primero, porque el adaptador typechequea contra
sus declaraciones):

```bash
pnpm --filter @pazos-dev/valuation-core run build
pnpm --filter @pazos-dev/valuation-core run test
pnpm --filter @pazos-dev/valuation-postgres run build
pnpm --filter @pazos-dev/valuation-postgres run test
```

Los tests importan el JavaScript compilado en `dist/`, así que hay que construir antes de probar. En
T7.1 no hay pruebas de base de datos.
