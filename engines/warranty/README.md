# Warranty — motor de garantías

Motor de garantías multiempresa del ERP modular: administra políticas reutilizables, asignaciones,
garantías otorgadas y recibidas independientes, cobertura, reclamos, resoluciones y ejecuciones
confirmadas. No ejecuta reparaciones, movimientos de stock, dinero, impuestos, facturas ni
reembolsos: el host resuelve permisos y referencias externas, Documents conserva binarios, WorkOrder
ejecuta reparaciones, Billing registra hechos económicos y comerciales e Inventory las unidades
físicas. Las condiciones configuradas no sustituyen obligaciones legales.

El diseño consolidado, las doce decisiones aprobadas (DW1–DW12), las specs y las tasks
T10.1–T10.16 viven en [`odd/tasks/warranty.md`](odd/tasks/warranty.md).

## Estado actual (T10.2)

T10.1 crea la estructura publicable del motor: los paquetes `core` y `postgres`, sus barriles, la
skill local de ingeniería pragmática, este README y la documentación mínima del motor.

T10.2 agrega los fundamentos del core: errores base `DomainError` / `ApplicationError` y errores por
concepto, identificadores opacos sin normalización, `Quantity` exacta y positiva con `Decimal`,
`Term` con calendario UTC (clamp de fin de mes y años bisiestos), `InstantRules` para instantes
explícitos, `PhysicalReference`, `Direction`, `CompanyScope` y los puertos `Clock`, `IdGenerator` y
`UnitOfWork`.

**No hay todavía** políticas, asignaciones, garantías, reclamos, resoluciones, ejecuciones, schema,
migraciones, SQL, stores ni adaptadores en memoria; esos contratos se implementan y documentan en
las tasks siguientes (por ejemplo T10.3+ para dominio de pólizas y garantías, T10.4+ para
persistencia y T10.15 para la API pública completa y documentación de integrador).

Los tests del core fijan la superficie de runtime y el comportamiento de los fundamentos. No
requieren PostgreSQL.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/warranty-core` | `packages/core` | Núcleo embebible: dominio puro y aplicación CQRS, sin framework, I/O ni base de datos |
| `@pazos-dev/warranty-postgres` | `packages/postgres` | Adaptador PostgreSQL con schema `warranty`, migraciones versionadas, RLS y repositorios (task futura) |

`@pazos-dev/warranty-core` depende de `@pazos-dev/money` para cantidades exactas; `@pazos-dev/warranty-postgres`
depende del core y de `pg`.

## Decisiones aprobadas (DW1–DW12)

| ID | Decisión |
| --- | --- |
| DW1 | Cantidad o unidad física, identificadores opacos y físicos genéricos opcionales |
| DW2 | Modelo unificado `issued` / `received`, contraparte y reclamos independientes |
| DW3 | Disparadores invoice / delivery / activation / manual, inicio diferido y vigencia derivada |
| DW4 | Políticas reutilizables, asignaciones independientes, versionado y snapshot congelado |
| DW5 | Continuidad `remaining` / `restart` / `manual`, reemplazos parciales y cadena de sucesores |
| DW6 | Siete estados de reclamo, historial, transiciones explícitas y concurrencia |
| DW7 | Resoluciones tipadas con líneas, revisiones y ejecuciones parciales idempotentes |
| DW8 | Alta manual, importación y custom, cuatro orígenes, evidencia externa y auditoría |
| DW9 | Core independiente, CQRS, PostgreSQL modular, schema `warranty`, RLS y UoW |
| DW10 | Integración híbrida vía host, outbox/inbox y contratos versionados sin broker |
| DW11 | Fachada modular, comandos explícitos, DTO y queries tipados |
| DW12 | TDD incremental, skill obligatoria, gates, benchmarks y verificación observada |

El detalle de cada decisión, los límites y los criterios de aceptación por task están en el
[plan](odd/tasks/warranty.md); este scaffold no anticipa esas decisiones.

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

Para correr solo los paquetes de Warranty (el core primero, porque el adaptador typechequea contra
sus declaraciones):

```bash
pnpm --filter @pazos-dev/warranty-core run build
pnpm --filter @pazos-dev/warranty-core run test
pnpm --filter @pazos-dev/warranty-postgres run build
pnpm --filter @pazos-dev/warranty-postgres run test
```

Los tests importan el JavaScript compilado en `dist/`, así que hay que construir antes de probar. En
T10.2 el core no tiene pruebas de base de datos y el adaptador PostgreSQL sigue siendo el scaffold de
T10.1.
