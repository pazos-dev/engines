# @pazos-dev/warranty-postgres

Adaptador PostgreSQL del motor de garantías Warranty: schema `warranty` con migraciones versionadas
`0001`–`0017`, RLS forzada por empresa y persistencia de políticas, asignaciones, snapshots,
garantías, evidencia, ciclo de vida (activación, correcciones y anulación), reclamos con
transiciones, evidencia auditada, resoluciones y reservas de cobertura, ejecuciones parciales,
transferencias de reemplazo, idempotencia local, inbox de hechos externos, outbox transaccional de
eventos de garantías/reclamos y read models paginados. Usa `@pazos-dev/warranty-core` y `pg`.

Exporta desde la raíz únicamente (sin repositorios, sesión ni implementaciones internas):

- **`PostgresWarrantyPolicyStore`**: implementa `WarrantyPolicyStore`, `WarrantyGrantStore`,
  `WarrantyFactStore` y expone `readModels` (`WarrantyReadModel`) para un `CompanyScope`. El pool se comparte, pero el adaptador se construye con el ámbito de la empresa; cada unidad de trabajo de
  escritura (`run(scope, work)`) abre una transacción con `BEGIN` por defecto y fija `app.company_id` con `set_config(..., true)` de forma transacción-local, mientras que `withReadSnapshot(work)`
  abre (o reutiliza) una instantánea de solo lectura (`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;`).
  Las transacciones anidadas con la misma empresa se unen a la exterior y un ámbito distinto se rechaza con `WarrantyCompanyScopeMismatchError`; una lectura con snapshot dentro de una escritura
  falla con `ReadSnapshotConflictError` y una escritura dentro de un snapshot falla con
  `WriteInReadSnapshotError` (ambos `WarrantyPostgresError`). Sus repositorios `policies`, `assignments`, `snapshots`,
  `grants`, `claims`, `lifecycle`, `idempotency`, `inbox` y `outbox` implementan los puertos del core (inserción, revisión
  optimista por versión, baja/reactivación lógica, asignaciones idempotentes por clave lógica
  general o por tercero, búsquedas por sellable, filtros por dirección/estado, snapshots congelados
  por política/versión/tracking con inserción atómica idempotente, grants con dedupe durable por
  hecho de origen, evidencia con historial de retiro, hechos append-only de ciclo de vida con
  bloqueo por grant para comandos y claves idempotentes con fingerprint y replay) y las consultas
  se resuelven con `PolicyQueries`/`PolicyCommands`/`GrantQueries`/`GrantCommands` del core. El
  repositorio `inbox` inserta con `ON CONFLICT DO NOTHING` sobre
  `(company_id, producer, consumer, message_id)`, devuelve el resultado guardado ante replay del
  mismo fingerprint, falla con `IDEMPOTENCY_KEY_CONFLICT` si el fingerprint difiere y opera en la
  misma transacción que el efecto de `WarrantyFactCommands` (los errores pendientes revierten
  efecto e inbox). La inserción de grants usa `ON CONFLICT DO NOTHING` y resuelve la fila existente
  sin abortar la transacción. Si el `rollback` falla, la sesión descarta la conexión del pool con el error; una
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
  su `down` elimina solo esas tablas y funciones sin tocar 0001 ni el schema. La migración forward
  `0005_grant_lifecycle` agrega las tablas append-only `grant_activations`,
  `grant_date_corrections` y `grant_cancellations` (PK/únicos/FK compuestas por empresa, checks de
  fechas y auditoría, triggers de inmutabilidad), índices de vigencia/unidad/referencias físicas
  (`grants_starts_at_idx`, `grants_ends_at_idx`, GIN `grants_physical_references_idx`) y RLS forzada
  con `tenant_isolation`; su `down` quita solo lo agregado por 0005 y preserva los grants. La
  migración forward `0007_warranty_inbox` agrega `warranty.inbox_message` (`company_id`,
  `producer`, `consumer`, `message_id`, `topic`, `payload_version`, `payload_fingerprint`,
  `status`, `result` JSONB, `received_at`, `processed_at`) con PK compuesta, checks de texto,
  versión, fingerprint, estado y forma JSON, índices por tópico/recepción, trigger de inmutabilidad
  y RLS forzada con `tenant_isolation`; su `down` elimina solo lo agregado por 0007. La migración
  forward `0009_warranty_outbox` agrega `warranty.outbox_message` y `warranty.outbox_delivery`
  (PK/únicos/FK compuestas por empresa, check JSONB de `payloadVersion` positivo, estados/intentos e
  índice de claim), RLS forzada con `tenant_isolation` y política para `erp_outbox_coordinator`
  (rol condicional sin `BYPASSRLS`, grants solo de lectura/escritura sobre outbox); su `down` elimina
  solo esas tablas y el usage del coordinador.
  La migración forward `0010_warranty_claims` agrega `claims`, `claim_transitions` y
  `claim_evidence` con PK/FK compuestas por empresa (grant y reclamo relacionado), checks de
  cantidad/estado/cierre/autorización/evidencia, triggers de inmutabilidad, versión monotónica y
  transiciones, índices por estado/garantía/contraparte con `opened_at,id`, y RLS forzada con
  `tenant_isolation`; su `down` elimina solo esas tablas y funciones. El repositorio `claims`
  implementa `readHistory` con una sola sentencia SQL que agrega en JSONB el claim, sus transiciones
  y toda la evidencia (incluida la retirada) con timestamps UTC `Z`, de modo que READ COMMITTED no
  mezcla versiones; `claimFromRow` arma el agregado activo y el historial conserva las filas
  retiradas. La migración forward `0011_claim_resolutions` agrega `claim_resolutions` (puntero
  vigente único por reclamo con trigger monotónico), `claim_resolution_revisions` y
  `claim_resolution_lines` inmutables (checks de kind/effect/cantidad/descripción), y
  `grant_coverage_reservations` con FK compuestas a grant/claim/línea, check de auditoría de
  liberación, triggers de identidad/cantidad inmutable y transición `active -> released/consumed`
  sin DELETE, índice único parcial de reserva activa por línea de revisión e índices por
  `(company_id, grant_id, status)` y `(company_id, claim_id, revision)`; las cuatro tablas tienen
  RLS `ENABLE` + `FORCE` con `tenant_isolation` y su `down` elimina solo lo agregado por 0011. El
  repositorio `claims` persiste revisiones/líneas y puntero vigente, lee la resolución actual y su
  historial, libera reservas activas con actor/motivo/instante e inserta reservas nuevas bajo el
  bloqueo por grant de `lifecycle.loadForUpdate` para serializar aprobaciones y revisiones sobre el
  mismo grant. Una reserva está activa en `at` cuando `created_at <= at` y `released_at` es nulo o
  posterior; los reclamos tardíos autorizados sobre garantías vencidas conservan su reserva activa
  con cobertura histórica y el saldo `available` se acota a cero o positivo.
- **`WarrantyPostgresError`**: errores propios con `name` `InvalidCompanyScopeError`,
  `WarrantyMigrationError`, `InvalidWarrantyRowError`, `ReadSnapshotConflictError` o
  `WriteInReadSnapshotError` (conserva la causa al traducir).
- **`CompanyScope`** del core como tipo de ámbito (sin `companyId` en DTOs de negocio).
- La raíz exporta además `WarrantyPostgresError` y `loadWarrantyMigrations`,
  `rollbackLastWarrantyMigration`, `runWarrantyMigrations`; `PgOutboxStore` ya no es export
  público (se usa a través de `store.outbox`). Un test de API fija las cinco claves exactas.

Los archivos de migración viven en `migrations/`. Los tests corren contra PostgreSQL real con
`scripts/run-tests.mjs`: sin `WARRANTY_TEST_DATABASE_URL` levantan un cluster descartable en
`tmpdir`; si la variable está definida se usa como servidor administrativo para crear y borrar una
base temporal `warranty_test_<hex>`. El soporte de tests prepara por base un rol de aplicación
`warranty_app_<hex>` sin `BYPASSRLS` ni owner con grants DML y lo borra al terminar; cada archivo
parte el schema `warranty` desde cero con las migraciones del paquete. Los tests de T10.7 cubren
además el inbox: efecto atómico, replay/conflicto, rollback de pendientes, constraints e
inmutabilidad, RLS sobre pool reutilizado y paridad con el adaptador en memoria. Los tests de T10.8
cubren outbox real: atomicidad con el hecho de negocio, claim concurrente con `SKIP LOCKED`, lease
vencido/intentos, renovación, backoff/tope, requeue manual, multi-consumidor y resumen del padre,
hechos distintos del mismo documento, replay sin duplicar eventos, RLS cruzada y coordinador. El E2E
T10.9 `tests/e2e-grant-readiness.test.mjs` valida además los flujos completos de Fase 3 (políticas,
garantías, factura parcial, inbox, RLS y outbox) contra PostgreSQL real; el baseline reproducible vive
en `../../bench` y el reporte de readiness en `../../docs/readiness.md`. Se rechaza `NODE_ENV=production`
y cualquier base que no sea `warranty_test_<hex>`; el adaptador nunca lee `DATABASE_URL`.

La migración forward `0012_claim_executions` agrega `warranty.claim_executions` con referencias
opacas, FKs compuestas, inmutabilidad y RLS forzada; la unicidad de referencia original se quita en
`0016_claim_execution_identity` para dejar la identidad durable en `(company_id, id)` y permitir
parciales distintos con la misma orden/referencia; el kind solo admite ejecutables
`repair|refund|other` (rechaza `reject` y `replacement` diferido) con matriz de efectos y check de
contrato de referencia (`workorder`/`work-order`, `billing`/`refund-confirmation`,
`host`/`evidence`), y un trigger BEFORE INSERT exige que la línea de resolución referenciada tenga
el mismo kind y effect que la ejecución. El repositorio liquida reservas `released`/`consumed` en la
misma UoW y los tests reales cubren paridad, carreras de versión/fuente/capacidad, out-of-order,
constraints, RLS y down de 0012.

La migración forward `0014_replacement_coverage` habilita ejecuciones replacement/transfer,
crea `warranty.claim_coverage_transfers` con FKs/únicos/inmutabilidad/RLS y añade
`replacement_provenance` a grants con guarda de ciclos; el trigger de consistencia de la
transferencia valida cantidad de sujeto de la sucesora contra la transferencia (unidad = 1),
fechas `starts_at`/`ends_at`, política de continuidad del snapshot, tracking/dirección/contraparte,
procedencia completa y que la cantidad no exceda la cobertura fuente ni el acumulado transferido.
Su down restaura 0013 y elimina solo lo agregado por 0014. La migración forward
`0015_replacement_effective_coverage` normaliza transferencias/sucesoras legadas al contrato
contractual real (entrega `occurred_at`), persiste `effectiveAt` en la procedencia, ancla el check
de período de `remaining`/`restart` en `occurred_at` y `manual` en
`greatest(occurred_at, recorded_at)`, agrega `effectiveAt` al check de forma y al trigger de
consistencia (debe coincidir con `greatest(occurred_at, recorded_at)`); su down normaliza los datos
y restaura constraints/trigger de 0014. Los tests reales cubren transferencias totales/parciales,
cadena, continuidad, capacidad y saldo transferido, cobertura derivada de sucesoras invoice,
correcciones de fechas, historial temporal, concurrencia, constraints e inserciones SQL inválidas,
RLS, outbox y migraciones 0014/0015 up/down.

La migración forward `0016_claim_execution_identity` reemplaza la constraint única `claim_executions_reference_key` por el índice único parcial `claim_executions_reference_single_use_key` (`where kind <> 'repair'`) y el índice no único `claim_executions_reference_idx`; conserva la PK `(company_id, id)` como identidad por `executionId` y su down restaura la constraint única previa
sin borrar filas (si existieran referencias repetidas válidas, falla explícitamente). La correlación
cross-flow de reembolsos/reemplazos con Billing usa el índice único parcial existente
`grants_source_fact_key` sobre `sourceFact` de la garantía sucesora (`commercialFact` en
`ConfirmReplacementInput`), sin columnas nuevas. Los tests reales cubren dos parciales con la misma
referencia y cantidad, replay/conflicto por `executionId`, `resolution-revised` con estado/versión y
cantidades ejecutadas/pendientes, IDs opacos con `:`, correlación Billing→reemplazo en ambos
sentidos y el up/down de `0016`.

T10.15 resuelve la deuda de N+1 y paginación de los read models: `readModels` implementa
`listPolicies`, `getApplicablePolicies`, `listGrants`, `listCoverage`, `listExpiringGrants` y
`listClaims` dentro de `session.readSnapshot` + `session.withCompany` (transacción REPEATABLE READ
READ ONLY con `app.company_id`/RLS activa) con SQL parametrizado y proyección directa a DTOs planos.
Políticas y aplicables usan proyección/CTE con
JOIN y filtro por sellable/tercero; reclamos usan una sentencia con agregados JSONB y orden
`opened_at,id collate "C"`; grants/cobertura/expiración proyectan la fila del grant y cargan
hechos de ciclo de vida, slices, reservas y ejecuciones en lotes por página (sin consultar por
fila ni rehidratar agregados), evaluando el estado derivado con la misma lógica pura que memoria.
La paginación keyset usa el cursor opaco v1 del core atado a empresa/filtro/colección con orden
`recorded_at,id collate "C"` (o `id` para políticas y `opened_at,id` para reclamos), `limit`
1–100 (default 50), `total` opt-in y rechazo tipado de cursores alterados, de otro filtro u otra
empresa y límites inválidos. `listExpiringGrants` exige `at` explícito y proyecta el saldo con las
reservas activas en ese instante; los listados con estado derivado (`listGrants` con `status`,
`listCoverage` con `status` y `listExpiringGrants`) recorren chunks de 250 filas empujando los
filtros SQL-seguros, con la medición T10.16 y los índices de cursor/orden agregados en la migración forward
`0017_read_model_cursor_indexes` (`grants_recorded_cursor_idx`,
`grants_direction_recorded_cursor_idx`, `claims_opened_cursor_idx`, con `id COLLATE "C"` y un
`down` seguro que sólo elimina esos índices). El test real `tests/read-models.test.mjs` verifica
paridad completa memoria/PostgreSQL, recorrido de páginas con empates y Unicode, `nextCursor`
agotado, `total`, aislamiento cross-tenant por RLS, rechazo de cursor de otra empresa y errores sin
cambios de estado.

La verificación final de release vive en `tests/release-readiness.test.mjs` (flujos cruzados
reales conclaims/resoluciones/ejecuciones/reemplazos, inbox/outbox, concurrencia, RLS/pool
reutilizado y FK compuestas/empresa); la consistencia de lecturas concurrentes se verifica en
`tests/read-consistency.test.mjs` (4 tests reales: SQL exacto e aislamiento, estabilidad ante
commits concurrentes con anidamiento, conflictos tipados/RLS/pool reutilizado y concurrencia de
fachada con cursor y derivados). El mapa E2E completo, los planes medidos y los comandos de
benchmark están en [`docs/readiness.md`](../../docs/readiness.md). La retención TTL/purge de claves
de idempotencia no está implementada y se documenta como brecha abierta. El modelo completo, el
esquema, los errores y la relación con el plan están en la
[README del motor](../../README.md) y en el [plan](../../odd/tasks/warranty.md).

## Consistencia de lecturas concurrentes

En PostgreSQL, la fachada (`Warranty`), las queries históricas y los read models ejecutan sus
lecturas dentro de `store.withReadSnapshot`/`PgSession.readSnapshot`, que abre exactamente
`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;` (sin parámetros) y fija `app.company_id` con
`set_config(..., true)` de forma transacción-local. Todas las lecturas de varios datasets comparten
la misma foto; el `commit`/`rollback` libera la conexión (o la descarta si el rollback falla) y
RLS sigue aplicada. Las escrituras (`run`/comandos) conservan su `BEGIN` por defecto (READ
COMMITTED) sin cambios. Una instantánea de lectura anidada del mismo ámbito se une a la exterior
y las lecturas anidadas de fachada/read models también; una lectura con snapshot dentro de una
transacción de escritura falla con `WarrantyPostgresError` `ReadSnapshotConflictError` y una
escritura dentro de una instantánea de solo lectura falla con `WriteInReadSnapshotError`. El host
no debe envolver lecturas en `store.run`; para que varias llamadas o páginas compartan una foto
debe usar `store.withReadSnapshot`. Los snapshots largos retienen `xmin`/vacuum y una conexión del
pool: mantener las páginas y solicitudes acotadas.
