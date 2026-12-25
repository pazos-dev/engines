# @pazos-dev/warranty-postgres

Adaptador PostgreSQL del motor de garantías Warranty: schema `warranty` con migraciones versionadas,
RLS forzada por empresa y persistencia de políticas, asignaciones, snapshots, garantías, evidencia e
idempotencia local. Usa `@pazos-dev/warranty-core` y `pg`.

Exporta desde la raíz:

- **`PostgresWarrantyPolicyStore`**: implementa `WarrantyPolicyStore` y `WarrantyGrantStore` para un
  `CompanyScope`. El pool se comparte, pero el adaptador se construye con el ámbito de la empresa y
  cada unidad de trabajo (`run(scope, work)`) abre una transacción y fija `app.company_id` con
  `set_config(..., true)` de forma transacción-local; las transacciones anidadas con la misma
  empresa se unen a la exterior y un ámbito distinto se rechaza con
  `WarrantyCompanyScopeMismatchError`. Sus repositorios `policies`, `assignments`, `snapshots`,
  `grants` e `idempotency` implementan los puertos del core (inserción, revisión optimista por
  versión, baja/reactivación lógica, asignaciones idempotentes por clave lógica general o por
  tercero, búsquedas por sellable, filtros por dirección/estado, snapshots congelados por
  política/versión/tracking con inserción atómica idempotente, grants con dedupe durable por hecho
  de origen, evidencia con historial de retiro y claves idempotentes con fingerprint y replay) y las
  consultas se resuelven con `PolicyQueries`/`PolicyCommands`/`GrantQueries`/`GrantCommands` del
  core. La inserción de grants usa `ON CONFLICT DO NOTHING` y resuelve la fila existente sin abortar
  la transacción. Si el `rollback` falla, la sesión descarta la conexión del pool con el error; una
  rama asíncrona que sobrevive a la transacción no puede usar el cliente liberado.
- **Migraciones**: `loadWarrantyMigrations(directory?)` lee `NNNN_<nombre>.{up,down}.sql` y calcula
  el checksum SHA-256 del `up`; `runWarrantyMigrations(pool, { appliedBy? })` aplica pendientes con
  bloqueo consultivo, verificación de checksums y una transacción por migración, y devuelve
  `{ applied }`; `rollbackLastWarrantyMigration(pool)` revierte la última (desarrollo/tests) y
  devuelve su versión o `null` sin usar `DROP SCHEMA`. La migración `0001_init` crea el schema
  `warranty` con las tablas `policies`, `policy_assignments` y `policy_snapshots`, claves primarias
  compuestas `(company_id, ...)` (snapshots por `company_id, policy_id, policy_version, tracking`),
  unicidad lógica de asignaciones `NULLS NOT DISTINCT`, FK compuestas por empresa, trigger de
  versión monotónica, snapshots inmutables, índices de consulta y RLS `ENABLE` + `FORCE` con la
  política `tenant_isolation` contra `app.company_id`. La migración forward `0002_grants` agrega
  `grants`, `grant_evidence` e `idempotency_keys` con PK/FK compuestas, snapshot JSONB congelado,
  cantidad exacta validada, índice único parcial de hecho de origen
  `(company_id, producer, fact_kind, fact_id, coalesce(source_line_id, ''), coalesce(source_unit_id, ''))`,
  triggers de inmutabilidad de grants e historial de evidencia, índices de consulta y RLS forzada;
  su `down` elimina solo esas tablas y funciones sin tocar 0001 ni el schema.
- **`WarrantyPostgresError`**: errores propios con `name` `InvalidCompanyScopeError`,
  `WarrantyMigrationError` o `InvalidWarrantyRowError` (conserva la causa al traducir).
- **`CompanyScope`** del core como tipo de ámbito (sin `companyId` en DTOs de negocio).

Los archivos de migración viven en `migrations/`. Los tests corren contra PostgreSQL real con
`scripts/run-tests.mjs`: sin `WARRANTY_TEST_DATABASE_URL` levantan un cluster descartable en
`tmpdir`; si la variable está definida se usa como servidor administrativo para crear y borrar una
base temporal `warranty_test_<hex>`. El soporte de tests prepara por base un rol de aplicación
`warranty_app_<hex>` sin `BYPASSRLS` ni owner con grants DML y lo borra al terminar; cada archivo
parte el schema `warranty` desde cero con las migraciones del paquete. Se rechaza `NODE_ENV=production`
y cualquier base que no sea `warranty_test_<hex>`; el adaptador nunca lee `DATABASE_URL`.

Deuda técnica para T10.15: las consultas de aplicabilidad resuelven políticas por N+1 y los listados
de políticas y grants no paginan por cursor; pasarán a SQL con JOIN/proyección DTO y paginación
keyset. La activación/vigencia, consumo de hechos de Billing y outbox/inbox quedan para T10.6–T10.8.

El modelo completo, el esquema, los errores y la relación con el plan están en la
[README del motor](../../README.md) y en el [plan](../../odd/tasks/warranty.md).
