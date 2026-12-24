# Warranty — motor de garantías

Motor de garantías multiempresa del ERP modular: administra políticas reutilizables, asignaciones,
garantías otorgadas y recibidas independientes, cobertura, reclamos, resoluciones y ejecuciones
confirmadas. No ejecuta reparaciones, movimientos de stock, dinero, impuestos, facturas ni
reembolsos: el host resuelve permisos y referencias externas, Documents conserva binarios, WorkOrder
ejecuta reparaciones, Billing registra hechos económicos y comerciales e Inventory las unidades
físicas. Las condiciones configuradas no sustituyen obligaciones legales.

El diseño consolidado, las doce decisiones aprobadas (DW1–DW12), las specs y las tasks
T10.1–T10.16 viven en [`odd/tasks/warranty.md`](odd/tasks/warranty.md).

## Estado actual (T10.4)

T10.1 crea la estructura publicable del motor: los paquetes `core` y `postgres`, sus barriles, la
skill local de ingeniería pragmática, este README y la documentación mínima del motor.

T10.2 agrega los fundamentos del core: errores base `DomainError` / `ApplicationError` y errores por
concepto, identificadores opacos sin normalización, `Quantity` exacta y positiva con `Decimal`,
`Term` con calendario UTC (clamp de fin de mes y años bisiestos), `InstantRules` para instantes
explícitos, `PhysicalReference`, `Direction`, `CompanyScope` y los puertos `Clock`, `IdGenerator` y
`UnitOfWork`.

T10.3 agrega las políticas reutilizables y sus asignaciones:

- Dominio: `WarrantyPolicy` inmutable y versionada (nombre, descripción opcional, dirección,
  `startsOn`, `Term`, cobertura con inclusiones/exclusiones, continuidad, estado activo y versión
  monotónica), `WarrantyPolicySnapshot` congelado con `policyId`, `policyVersion`, `schemaVersion`
  propio del snapshot, condiciones completas y `tracking` (`quantity` | `unit`), y
  `WarrantyPolicyAssignment` general o por tercero. Las revisiones y la baja/reactivación avanzan la
  versión de forma monotónica para que la concurrencia optimista no pierda cambios; la baja y la
  reactivación son lógicas y no alteran snapshots existentes. El `tracking`
  se elige al crear el snapshot (no viaja en la política) y forma parte de la identidad del
  snapshot junto con política y versión, así la misma versión sirve a sujetos por cantidad y por
  unidad (DW1). Crear un snapshot nuevo de una política inactiva se rechaza con
  `PolicyInactiveError`; los snapshots ya congelados siguen consultables por política, versión y
  tracking.
- Aplicación CQRS: `PolicyCommands` (`createPolicy`, `revisePolicy`, `activatePolicy`,
  `deactivatePolicy`, `createPolicySnapshot`), `AssignmentCommands` (`assignPolicy`,
  `assignPoliciesBulk`, `activateAssignment`, `deactivateAssignment`) y `PolicyQueries`
  (`getPolicy`, `listPolicies`, `getApplicablePolicies`, `getPolicySnapshot`) con DTOs planos, sin
  `companyId` de negocio. La asignación masiva es idempotente por clave lógica
  política+sellable+tercero; `getApplicablePolicies` devuelve todas las políticas activas
  compatibles con dirección, con especificidad general o de tercero explícita y sin elegir una
  política por prioridad. Los puertos de repositorio más `UnitOfWork` e `IdGenerator` viven en
  aplicación.
- Adaptador funcional en memoria: `InMemoryWarrantyPolicyStore`, fijado al `CompanyScope` del host,
  serializa unidades de trabajo, revierte ante error y aísla empresas. No reemplaza a PostgreSQL.

T10.4 agrega la persistencia PostgreSQL de políticas, asignaciones y snapshots:

- Schema `warranty` con migraciones versionadas `0001_init.{up,down}.sql` (runner con bloqueo
  consultivo, libro `warranty.schema_migrations`, verificación de checksum SHA-256, transacción por
  migración y rollback de la última): tablas `warranty.policies`, `warranty.policy_assignments` y
  `warranty.policy_snapshots`, todas con `company_id text not null`, claves primarias/únicas/FK
  compuestas por empresa, unicidad lógica de asignaciones general/por tercero (`NULLS NOT DISTINCT`),
  versión monotónica de política (trigger), snapshots inmutables con PK `(company_id, policy_id,
  policy_version, tracking)`, índices de consulta y RLS
  `ENABLE` + `FORCE` con `tenant_isolation` contra `current_setting('app.company_id', true)`.
- Adaptador `@pazos-dev/warranty-postgres`: `PostgresWarrantyPolicyStore` implementa
  `WarrantyPolicyStore` (repositorios de políticas, asignaciones y snapshots + `UnitOfWork`); cada
  unidad de trabajo abre una transacción y fija `app.company_id` de forma transacción-local, las
  transacciones anidadas con la misma empresa se unen a la exterior y un ámbito distinto se rechaza
  con `WarrantyCompanyScopeMismatchError`. Los errores propios son `WarrantyPostgresError` con
  `InvalidCompanyScopeError`, `WarrantyMigrationError` e `InvalidWarrantyRowError`.
- Los snapshots se insertan con `ON CONFLICT DO NOTHING` sobre su identidad y, si ya existe, se
  devuelve el equivalente (contenido distinto es `PolicySnapshotConflictError`), de modo que
  capturas concurrentes idénticas no fallan. Si el `rollback` de una transacción falla, la conexión
  se descarta con `release(error)` en vez de volver al pool compartido.
- El core agrega `WarrantyPolicy.rehydrate` y `WarrantyPolicySnapshot.rehydrate` para reconstruir
  versiones y snapshots persistidos conservando versión, `schemaVersion` y condiciones congeladas.

Deuda técnica registrada para T10.15: `getApplicablePolicies` aún resuelve políticas por N+1 y
`listPolicies` no pagina por cursor; se reemplazarán por consultas SQL con JOIN/proyección DTO y
paginación keyset.

**No hay todavía** garantías, reclamos, resoluciones, ejecuciones, evidencia, idempotencia, inbox ni
outbox; esos contratos se implementan y documentan en las tasks siguientes (T10.5+ y T10.15 para la
API pública completa y documentación de integrador).

Los tests del core fijan la superficie de runtime y el comportamiento de los fundamentos, las
políticas, asignaciones, snapshots y su rehidratación. Los tests de `@pazos-dev/warranty-postgres`
corren contra PostgreSQL real (cluster descartable local o `WARRANTY_TEST_DATABASE_URL`) con rol de
aplicación sin `BYPASSRLS` y cubren migraciones up/down, constraints compuestas y cross-company, RLS
sobre conexión reutilizada, rollback transaccional, concurrencia optimista y paridad con memoria.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/warranty-core` | `packages/core` | Núcleo embebible: dominio puro y aplicación CQRS, sin framework, I/O ni base de datos |
| `@pazos-dev/warranty-postgres` | `packages/postgres` | Adaptador PostgreSQL con schema `warranty`, migraciones versionadas, RLS y store de políticas/asignaciones/snapshots |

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
T10.4 el core suma `rehydrate` para políticas y snapshots; el adaptador PostgreSQL prueba migraciones,
RLS, constraints y paridad contra el adaptador en memoria sobre PostgreSQL real (levanta un cluster
descartable o usa `WARRANTY_TEST_DATABASE_URL` como servidor administrativo).
