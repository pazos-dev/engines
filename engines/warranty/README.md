# Warranty — motor de garantías

Motor de garantías multiempresa del ERP modular: administra políticas reutilizables, asignaciones,
garantías otorgadas y recibidas independientes, cobertura, reclamos, resoluciones y ejecuciones
confirmadas. No ejecuta reparaciones, movimientos de stock, dinero, impuestos, facturas ni
reembolsos: el host resuelve permisos y referencias externas, Documents conserva binarios, WorkOrder
ejecuta reparaciones, Billing registra hechos económicos y comerciales e Inventory las unidades
físicas. Las condiciones configuradas no sustituyen obligaciones legales.

El diseño consolidado, las doce decisiones aprobadas (DW1–DW12), las specs y las tasks
T10.1–T10.16 viven en [`odd/tasks/warranty.md`](odd/tasks/warranty.md).

## Estado actual (T10.16)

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

T10.5 agrega el alta y persistencia de garantías otorgadas y recibidas con evidencia auditada:

- Dominio: `WarrantyGrant` inmutable con `GrantId`, dirección `issued`/`received` independiente
  (la misma unidad puede tener ambas), sujeto discriminado `WarrantySubject` por cantidad exacta o
  unidad con cantidad implícita uno y referencias físicas opacas opcionales, contraparte opaca,
  snapshot congelado de condiciones (de política o `WarrantyPolicySnapshot.custom` con actor y
  motivo, sin crear una política ficticia), origen inmutable `billing | manual | replacement |
import`, fechas `recordedAt`/`occurredAt`/`startsAt`/`endsAt` sin inventar valores pendientes
  (`endsAt` se deriva del término UTC cuando hay `startsAt`), identidad de hecho de origen
  `GrantSourceFact` (productor, clase, id, documento, línea y unidad) y auditoría `actorId`/`reason`
  obligatoria para alta manual, importación y snapshot custom. La importación histórica separa
  fechas originales de `recordedAt` y exige hecho histórico verificado para estados `expired` o
  `annulled`. `EvidenceReference` (`documentId`, `kind`, `description?`, `addedAt`, `actorId`) vive
  en el módulo `evidence`, sin binarios ni OCR, y el grant rechaza documentos duplicados, permite
  agregar y retirar con validación.
- Aplicación CQRS: `GrantCommands` (`registerGrant` para origen billing con dedupe durable por
  `(empresa, productor, clase de hecho, id del hecho, línea y unidad si aplica)` —no solo por
  documento—, `registerManualGrant`, `registerCustomGrant` con `actorId`, `reason` e
  `idempotencyKey` explícita y sin dependencia de Billing, `importGrant`, `addEvidence` y
  `removeEvidence`) y `GrantQueries` (`getGrant`, `listGrants` con filtros básicos por dirección,
  sellable, tercero, unidad, origen, documento y referencia física, y `findGrantsByUnit`). Los
  replays devuelven la misma garantía sin duplicar y un payload distinto para la misma clave o hecho
  falla con `IdempotencyError` (`IDEMPOTENCY_KEY_CONFLICT`). Los comandos reciben reloj y generador
  de ids inyectados.
- Adaptador en memoria: `InMemoryWarrantyPolicyStore` ahora también implementa
  `WarrantyGrantStore` con repositorio de grants, evidencia e idempotencia, transacciones anidadas
  que se unen a la unidad de trabajo activa, rollback completo y aislamiento por `CompanyScope`.

T10.5 agrega la persistencia PostgreSQL de garantías, evidencia e idempotencia local:

- Migración forward `0002_grants.{up,down}.sql` (no altera `0001_init`): tablas
  `warranty.grants`, `warranty.grant_evidence` y `warranty.idempotency_keys`, todas con
  `company_id text not null`, PK/unique/FK compuestas por empresa, snapshot congelado en JSONB,
  cantidad exacta en texto validado, índice único parcial de hecho de origen tolerante a
  línea/unidad ausentes, FK compuesta de evidencia, triggers de inmutabilidad de grant y de
  historial de evidencia, índices de consulta por sellable/unidad/tercero/dirección/origen/documento
  y RLS `ENABLE` + `FORCE` con `tenant_isolation`. El `down` elimina solo lo agregado por 0002 sin
  `DROP SCHEMA`.
- `PostgresWarrantyPolicyStore` amplía sus repositorios con `grants` e `idempotency`; la sesión
  transaccional compartida mantiene el ámbito por transacción, los replays concurrentes de una
  misma clave devuelven la misma garantía y un conflicto de fingerprint falla tipado. La
  inserción de grants usa `ON CONFLICT DO NOTHING` y resuelve la fila existente sin abortar la
  transacción.

T10.6 agrega activación diferida, vigencia derivada, correcciones auditadas, anulación y consultas
de cobertura:

- Dominio: hechos append-only `GrantActivationFact`, `GrantDateCorrection` y `GrantCancellation`
  que conservan inmutables el grant registrado y su snapshot. La vigencia se deriva en UTC como
  `[startsAt, endsAt)` reutilizando `Term` (clamp de fin de mes y años bisiestos); fechas
  nulas/desconocidas y futuras permanecen `pending` con motivo sin sustituirse por el reloj ni por
  `recordedAt`, los estados efectivos son `pending`, `active`, `expired` y `cancelled` sin columna
  mutable ni cron, y `GrantRules.deriveState` aplica solo los hechos registrados hasta el instante
  consultado. La activación es idempotente (replay exacto sin cambios, conflicto tipado ante otro
  hecho/fecha y corrección auditada), las entregas parciales son grants independientes que no
  reinician una garantía activa, las correcciones guardan actor/motivo/valores previos y nuevos y
  recalculan `endsAt` sin tocar el snapshot, y la anulación es explícita y terminal. Queda el punto
  de extensión `GrantDateCorrectionGuard` para bloquear correcciones cuando existan reclamos o
  ejecuciones incompatibles (T10.10+).
- Aplicación CQRS: `GrantCommands.activateGrant`, `correctGrantDates` y `cancelGrant` con
  DTOs planos, fechas ISO UTC, cantidades decimales string, sin `companyId` ni retorno de entidades,
  idempotencia/replay por clave y fingerprint canónico; `GrantQueries.getCoverage` (estado,
  intervalo y saldo exacto `granted`/`pending`/`reserved`/`available` (`reserved` es la suma exacta
  de reservas activas en el instante consultado, con `transferred`/`terminated` en cero hasta
  T10.12/T10.13 y `available` nunca negativo; en grants con `startsOn: invoice` la cobertura
  efectiva surge de los slices de factura elegibles en el instante consultado y el resto queda
  `pending`),
  `listCoverage` con filtros por unidad, referencia física, tercero, origen,
  documento, dirección, estado derivado e instante, `listGrants` filtrable por estado/vigencia,
  `listExpiringGrants` por ventana de expiración y `findGrantsByPhysicalReference`.
- Adaptador en memoria: `InMemoryWarrantyPolicyStore` implementa `GrantLifecycleRepository` con
  transacciones y rollback coherentes con PostgreSQL.

T10.6 agrega la persistencia PostgreSQL del ciclo de vida:

- Migración forward `0005_grant_lifecycle.{up,down}.sql` (no toca 0001–0004): tablas append-only
  `warranty.grant_activations`, `warranty.grant_date_corrections` y `warranty.grant_cancellations`
  con `company_id text not null`, PK/únicos/FK compuestas por empresa, checks de fechas y
  auditoría, triggers de inmutabilidad, índices de vigencia/unidad/referencias físicas y RLS
  `ENABLE` + `FORCE` con `tenant_isolation`. El `down` elimina solo lo agregado por 0005 sin
  `DROP SCHEMA` y conserva los grants.
- `PostgresWarrantyPolicyStore` amplía sus repositorios con `lifecycle` (carga pura y con bloqueo
  por grant para comandos, inserciones append-only con conflicto idempotente); los comandos y
  consultas del core resuelven paridad con memoria, incluyendo aislamiento RLS en pool reutilizado
  y rechazo de escrituras cruzadas en las tablas nuevas.

T10.7 agrega el consumo de hechos de Billing por host, decoder v1, inbox durable e idempotencia:

- Dominio/aplicación: decoder puro `decodeBillingWarrantyGrantRequested` para el tópico
  `billing.warranty-grant-requested` (`payloadVersion: 1`) que valida sobre durable
  (`producer`, `messageId`, `topic`, `aggregateId?`, `idempotencyKey?`, `payloadVersion`,
  `payload`, `correlation`/`causation` opcionales y `receivedAt` explícito), `eventKind`
  (`product-delivery`, `service-delivery`, `goods-receipt`, `customer-return`,
  `supplier-return`), `deliveryId`/`receiptId`/`returnId` según el hecho, `quantity` decimal
  string, `unitIds` de una sola unidad solo con tracking `unit`, `occurredAt` ISO o null,
  `sellableId`/referencias nulas y `warrantyPolicy` opaco con tracking, `policyId`/`policyVersion`
  opcionales y extras; versión/tópico/eventKind desconocidos o payload/envelope malformados son
  errores permanentes tipados (`WarrantyIntegrationError`, clasificación `pending`/`permanent`),
  sin importar ningún paquete de Billing.
- Mapeo del host: `product-delivery`/`service-delivery` crean grant `issued` y `goods-receipt`
  grant `received` (contraparte `partyId`) con `sourceFact` producer del mensaje (`billing`),
  `factKind` = `eventKind`, `factId` dinámico, documento/línea y `unitId` cuando el sujeto es
  unidad; `tracking: unit` usa `unitIds[0]` como sujeto unitario y `tracking: quantity` usa la
  cantidad exacta. Si el snapshot tiene `startsOn: delivery` y `occurredAt` conocido, el grant
  nace con `startsAt`/`endsAt` derivados del término congelado; con `occurredAt` nulo o con otros
  disparadores (`invoice`/`activation`/`manual`) queda pendiente sin inventar fechas. Las
  devoluciones (`customer-return`/`supplier-return`) nunca crean grant: se registran como
  resultado `no-grant`/`return-fact` (`ignored`) con el contexto decodificado para reclamos y
  transferencias futuras. Falta de `sellableId` (servicio manual) o snapshot incompleto/irresoluble
  queda como error pendiente y el host reintenta; nunca se consulta la política actual.
- Snapshots completos: se acepta un `WarrantyPolicySnapshot` congelado completo traído en
  `warrantyPolicy`/extras (misma forma y `schemaVersion`), o se resuelve la versión congelada
  almacenada por `policyId`/`policyVersion`/`tracking` con el repositorio de snapshots; si falta o
  no es completo, el hecho queda pendiente sin grant.
- Inbox y consumer `WarrantyFactCommands.consumeBillingFact`: fija el ámbito con `CompanyScope`,
  decodifica/mapea y aplica el efecto en la misma unidad de trabajo que inserta el registro de
  inbox `(empresa, producer, consumer, messageId)` con fingerprint SHA-256 del payload canónico,
  estado (`processed`/`ignored`), resultado JSONB y `receivedAt`/`processedAt` explícitos. Mismo
  mensaje y mismo fingerprint devuelve el resultado guardado sin duplicar; mismo `messageId` con
  otro payload falla con `IdempotencyError` (`IDEMPOTENCY_KEY_CONFLICT`); un mismo hecho de origen
  con otro mensaje deduplica por la clave durable del grant y un payload semántico distinto es
  conflicto. Los errores pendientes revierten efecto e inbox para reintento del host; los
  permanentes quedan clasificados. No hay broker ni red en el core.
- Contratos host de factura y activación: `GrantCommands.activateFromInvoiceFact` y
  `activateFromActivationFact` reciben DTOs explícitos con `grantId`, `factId`, documento/línea,
  fecha real (`occurredAt`), slice explícito cantidad/unidad y clave idempotente estable; validan
  el slice contra el sujeto de la garantía y reutilizan la lógica existente de activación
  (replay, conflicto, activación pendiente si la garantía aún no existe) sin asumir que Billing
  emita esos hechos.
- Persistencia PostgreSQL: migración forward `0007_warranty_inbox.{up,down}.sql` con
  `warranty.inbox_message` (`company_id`, `producer`, `consumer`, `message_id`, `topic`,
  `payload_version`, `payload_fingerprint`, `status`, `result` JSONB, `received_at`,
  `processed_at`), PK compuesta por empresa/productor/consumidor/mensaje, checks de texto,
  versión, fingerprint, estado y forma JSON, índices por tópico y recepción, trigger de
  inmutabilidad, RLS `ENABLE` + `FORCE` con `tenant_isolation` y `down` que elimina solo lo
  agregado por 0007. El adaptador en memoria y `PostgresWarrantyPolicyStore` exponen `inbox` con
  paridad transaccional y aislamiento por empresa.

T10.8 agrega el outbox transaccional y los eventos versionados de garantías:

- Protocolo outbox en core (`application/shared/outbox` y `OutboxError`): puertos
  `enqueue`/`addDelivery`/`claim`/`renewLease`/`markDone`/`markFailed`/`requeue` equivalentes al
  contrato transversal `docs/outbox-inbox.md`, validación de sobre con `payloadVersion` entero
  positivo obligatorio y errores tipados (`InvalidOutboxPayloadError`, `InvalidOutboxRequestError`,
  `OutboxDuplicateMessageError`, `OutboxMessageNotFoundError`). `WarrantyGrantStore` expone
  `outbox`; el adaptador en memoria clona mensajes/entregas en la unidad de trabajo para revertir
  el outbox ante rollback y reproduce lease, intentos, backoff exponencial, requeue manual y el
  estado resumen del mensaje padre.
- Eventos de Warranty (producer `warranty`, `payloadVersion: 1`): `warranty.grant-registered`
  (alta manual/custom/import/invoice/inbox solo cuando el hecho se crea, con sujeto, origen,
  contraparte, snapshotRef mínimo y fechas ISO UTC), `warranty.grant-activated` (activaciones
  nuevas con `startsAt` concreto, nunca pendientes ni replay; cada slice de factura emite un
  evento propio con `factId`, `quantity` decimal, `unitId` si aplica, `sourceDocumentId` y
  `sourceLineId` opcional, y suprime el evento genérico de la activación) y
  `warranty.grant-cancelled` (solo anulación creada, con actor y motivo). Los constructores
  determinan `messageId`, `aggregateId = grantId` e `idempotencyKey` estables por hecho
  (`grant:<grantId>:registered`, `grant:<grantId>:activated:<activationId>` para activaciones
  genéricas, `grant:<grantId>:activated:<factId>` para slices, y
  `grant:<grantId>:cancelled:<cancellationId>`); no se serializa el agregado ni el snapshot
  completo y el replay idempotente no duplica mensajes.
- Persistencia PostgreSQL: migración forward `0009_warranty_outbox.{up,down}.sql` con
  `warranty.outbox_message` y `warranty.outbox_delivery` (PK/únicos/FK compuestas por empresa,
  check JSONB de `payloadVersion` positivo, estados e intentos, índice de claim), RLS `ENABLE` +
  `FORCE` con `tenant_isolation` y política permisiva para `erp_outbox_coordinator` (rol condicional
  sin privilegios ni `BYPASSRLS`; grants solo `select,insert,update` sobre las tablas de outbox);
  `down` elimina solo las tablas y el usage del coordinador sin tocar schema, rol ni otras tablas.
  `PgOutboxStore` implementa claim con `FOR UPDATE SKIP LOCKED`, lease renovable, transiciones
  condicionadas por `claim_id`, vencimiento al máximo de intentos (incluidas las entregas
  `pending` cuyos intentos agotan un `maxAttempts` reducido) con limpieza acotada por lote,
  bloqueo del mensaje padre antes de crear entregas, backoff y requeue bajo la misma UoW que el
  hecho de negocio. El test real cubre atomicidad, concurrencia de claim y de alta de entregas,
  lease vencido,
  reintentos/tope, requeue, multi-consumidor y resumen del padre, claves de hechos distintos,
  replay sin duplicados, RLS cruzada y visibilidad del coordinador.

T10.9 verifica el readiness de Fase 3 y agrega documentación parcial y baseline de benchmark:

- E2E real PostgreSQL: `packages/postgres/tests/e2e-grant-readiness.test.mjs` cose en una suite serial
  políticas/asignaciones/snapshots congelados y evidencia, alta billing/manual/custom/import con
  idempotencia y outbox, slices parciales cantidad/unidad con cobertura `pending`/`available` y eventos
  por slice, fixtures v1 de Billing en inbox (atomicidad/replay/conflicto/rollback/`companyId`/
  devoluciones), RLS/sin contexto/coordinador de outbox, claim/lease/ack y anulación de grant, y bordes
  de calendario (bisiesto/clamp/expiración). Los flujos de Fase 5 quedan listados como brechas fuera de
  alcance.
- Documentación parcial: [`docs/readiness.md`](docs/readiness.md) reporta estado T10.1–T10.9, cobertura
  S8/DW1–DW12 de Fase 3, gates observados, límites (sin reclamos/resoluciones/ejecuciones/transferencias
  ni WorkOrder; integraciones híbridas por host; contratos de factura/activación explícitos), deuda
  técnica y handoff a T10.10.
- Benchmark reproducible: [`bench/`](bench/README.md) es un paquete privado sin dependencias nuevas
  (`node engines/warranty/bench/src/main.mjs`), con semilla 42, Mulberry32, percentiles exactos por rango
  más cercano, warmup separado, errores esperados/inesperados, memoria, contención de locks y
  durabilidad efectiva reportada; levanta un clúster PostgreSQL descartable o usa
  `WARRANTY_BENCH_DATABASE_URL` con base temporal `warranty_bench_<hex>`, rol de aplicación
  `NOBYPASSRLS` y migraciones `0001`–`0009`. Escenarios: alta de grants, activación/invoice slices
  4+6/10, queries de cobertura/listados, inbox consume/replay/conflicto y protocolo de outbox. Resultados
  observados y regenerados en `bench/results/2026-12-25-b46e6d0.md` (full 10k, concurrencias
  efectivas verificadas 1/8/16/32, 3 reps, 320 muestras en queries y >=128 en el resto) y
  `bench/results/2026-12-25-b46e6d0-100k.md` (query-only 100k, 320 muestras), con clúster descartable
  no durable (`fsync=off`, `synchronous_commit=off`, `full_page_writes=off`, experimental) y dataset
  1M sin verificar; no se fijan SLO ni presupuestos de producción.

T10.12 agrega confirmación de ejecuciones parciales:

- Dominio y aplicación: `WarrantyExecution`/`ExecutionReference` inmutables con referencia opaca
  `{source,resourceType,resourceId}` validada por contrato de tipo de línea: `repair` exige
  `workorder`/`work-order` (orden técnica), `refund` exige `billing`/`refund-confirmation`
  (confirmación comercial) y `other` exige `host`/`evidence` (evidencia explícita); `reject` no
  ejecuta y `replacement` queda diferido con `ClaimReplacementDeferredError` (T10.13). Los
  contratos se exportan como `EXECUTION_REFERENCE_CONTRACTS`/`executionReferenceContractFor` sin
  importar WorkOrder ni Billing. Cantidad exacta, fechas efectiva/registro con instante efectivo
  `max(occurredAt, recordedAt)` y efecto `preserve|terminate`; `ClaimCommands.startExecution` y
  `confirmExecution` con idempotencia, versión esperada y `executionId` obligatorio y estable (solo la referencia `repair` `work-order` puede repetirse entre parciales; `refund-confirmation`/`evidence` son de uso único por empresa entre reclamos;
  mismo `executionId` con mismo payload es replay y con payload/referencia distinta es
  `ExecutionFactConflictError`), ejecuciones parciales acumuladas por línea y transición automática
  `approved→inExecution` o `approved→resolved` inmediata / `inExecution→resolved` solo al completar
  todas las líneas efectivas (líneas `reject` decididas no requieren ejecución).
- Reservas y balance: ejecuciones `preserve` reducen la reserva pendiente y conservan cobertura;
  `terminate` consume la reserva y acumulan `balance.terminated`, con estado explícito `terminated`
  cuando toda la cobertura queda terminada (distinto de anulada/reemplazada); `available =
base - reserved - terminated` exacto y `getCoverage`/`listCoverage` cargan ejecuciones. La
  capacidad al comprometer cobertura separa la elegibilidad histórica del reclamo al abrirse
  (bruta de terminaciones posteriores) y resta las terminaciones globales efectivas en `at` más
  las reservas pendientes de otros reclamos, sin doble contar lo ya ejecutado; las reservas
  descuentan ejecuciones por `claimId`/`lineId` estable entre revisiones con `effectiveAt >
createdAt` y `effectiveAt <= at`, y se liquidan en `max(reservation.createdAt, max effectiveAt)`
  de todas las ejecuciones de la línea (incluidas las ocurridas fuera de orden). La revisión
  conserva el piso de cantidades ya registradas, calcula lo pendiente/ejecutado solo con
  ejecuciones efectivas al instante de revisión y mantiene reservas pendientes aunque resuelva el
  reclamo, hasta que la ejecución futura sea efectiva; cancelación en `inExecution` bloquea
  efectos irreversibles y exige guarda de nada irreversible para preservar; `cancelGrant` bloquea
  reservas activas y ejecuciones irreversibles.
- Persistencia PostgreSQL: migración forward `0012_claim_executions.{up,down}.sql` con
  `warranty.claim_executions` (PK/FK compuestas al reclamo con su grant y a la línea de resolución,
  kind limitado a `repair|refund|other` con matriz de efectos y contrato de referencia por kind,
  trigger de línea que exige kind/effect coincidentes con la resolución, trigger de inmutabilidad,
  índices y RLS forzada) y liquidación de reservas `released`/`consumed` en la misma UoW; `down`
  elimina solo lo agregado por 0012. La unicidad de `(company_id, reference_source,
reference_resource_type, reference_resource_id)` se reemplaza en `0016` por un índice único parcial `where kind <> 'repair'` (solo repair repite) más uno no único; la identidad durable
  queda en `(company_id, id)` más la idempotencia del comando. Los eventos outbox de
  reclamo/ejecución se agregan en T10.14.

T10.13 agrega transferencia de cobertura por reemplazo:

- Dominio/aplicación: `CoverageTransfer` y `ReplacementProvenance` inmutables; `confirmReplacement`
  (mantiene `confirmExecution` rechazando líneas replacement) exige línea `replacement`/`transfer`
  vigente, referencia opaca `host/replacement-delivery`, cantidad parcial/total exacta y sujeto
  sucesor explícito con el mismo tracking (puede cambiar sellable o unidad) y `commercialFact`
  opcional (clave comercial estable `GrantSourceFact`, p. ej. product-delivery de Billing) que se
  persiste como `sourceFact` de la sucesora. Crea la garantía sucesora con origen `replacement`,
  snapshot congelado copiado íntegro, dirección/contraparte originales y procedencia
  (`previousGrantId`, `claimId`, revisión, línea, ejecución, transferencia, `effectiveAt` y
  referencia); valida cadena sin ciclos/ancestros. El instante efectivo de la
  transferencia es `effectiveAt = max(occurredAt, recordedAt)`: la reducción de la garantía original
  ocurre en ese instante y la disponibilidad de la sucesora queda esperando hasta él, de modo que
  nunca hay doble disponibilidad de la misma cantidad (antes de `effectiveAt` la original conserva
  su cobertura y la sucesora queda `pending` con disponible 0; una apertura en la sucesora antes de
  `effectiveAt` se rechaza por no vigente). Las fechas contractuales del sucesor siguen la entrega
  real DW5: `remaining` arranca en `occurredAt` y conserva `endsAt` original (si la entrega llega
  vencida el sucesor nace con `endsAt <= startsAt`, estado `expired` y saldo disponible 0, sin
  período negativo ni extensión), `restart` arranca en `occurredAt` y reinicia el término desde la
  entrega real (`term.endsAt(occurredAt)`), y `manual` exige fechas explícitas + actor/motivo, con
  `startsAt >= effectiveAt` (un inicio anterior o solapado con la transferencia se rechaza con
  `CoverageTransferInvalidPeriodError`). La ventana de cobertura de una sucesora combina las fechas
  contractuales corregidas por el ciclo de vida (`correctGrantDates`, con precedencia de anulación
  y hechos históricos) y el instante persistido en la procedencia: `effectiveStart = max(startsAt
corregido, effectiveAt)` y `effectiveEnd = endsAt corregido`; antes del inicio queda `pending` con
  motivo, dentro queda `active` con saldo completo, al vencer queda `expired` con disponible 0 y una
  ventana vacía o invertida queda `expired` sin cobertura. Para `remaining` y `restart` los overrides de
  continuidad (`startsAt`/`endsAt`/`term`/actor/motivo de continuidad) se rechazan con
  `ClaimReplacementContinuityOverrideNotAllowedError`; en `manual` el actor/motivo de continuidad
  queda persistido en la transferencia y en la garantía sucesora. Las garantías sucesoras con
  snapshot `startsOn: invoice` derivan su cobertura de la ventana explícita de continuidad
  (`startsAt`/`endsAt`): cobertura total otorgada disponible dentro de la ventana, `pending = 0`,
  estado `active`/`expired`/`pending` según esas fechas, sin exigir slices de factura; las
  garantías invoice no reemplazadas mantienen el comportamiento de slices. La garantía original no
  se muta/anula/borra: `balance.transferred` suma ejecuciones `transfer` efectivas,
  `available = max(0, base - reserved - transferred - terminated)` y el estado derivado pasa a
  terminal `replaced` si hay transferencias y `transferred + terminated >= cobertura activa`, o a
  `terminated` si solo hay terminaciones que agotan la cobertura (parcial permanece activa con
  saldo); dirección opuesta intacta. Apertura, aprobación, revisión y reclamos tardíos autorizados
  descuentan las transferencias globales efectivas además de terminaciones y reservas pendientes
  (sin doble contar lo ya ejecutado); `confirmReplacement` revalida saldo fuente, reserva y que la
  suma de transferido, terminado y reservado no exceda la cobertura. Liquidación de reserva
  `consumed` al completar línea y progresión del reclamo a `resolved` como en T10.12. La
  transacción encola `warranty.grant-registered` del sucesor y el nuevo
  `warranty.coverage-transferred` (`payloadVersion: 1`, claves determinísticas); los eventos de
  reclamo/ejecución se agregan en T10.14. Idempotencia, replay/conflicto, rollback y concurrencia
  por versión/locks; consultas de transferencias y procedencia en DTO.
- Persistencia PostgreSQL: migración forward `0014_replacement_coverage.{up,down}.sql` habilita
  ejecuciones `replacement/transfer` con contrato de referencia, agrega
  `warranty.claim_coverage_transfers` (PK/FK compuestas, unicidad por ejecución/sucesora/referencia,
  check de período, trigger de inmutabilidad, índices y RLS forzada) y `replacement_provenance`
  JSONB en grants con check de forma, origen y guarda de ciclos; el trigger de consistencia valida
  que la sucesora copie snapshot, tracking, dirección y contraparte, que su cantidad de sujeto
  iguale la transferida (unidad = 1), que sus fechas coincidan con
  `successor_starts_at`/`successor_ends_at`, que la política de continuidad del snapshot coincida
  con `continuity_policy`, que la procedencia coincida con la transferencia y que la cantidad no
  exceda la cobertura fuente ni el acumulado transferido; `down` restaura constraints/triggers de
  0013 y elimina solo lo agregado por 0014. La migración forward
  `0015_replacement_effective_coverage.{up,down}.sql` normaliza transferencias legadas al contrato
  contractual real, persiste `effectiveAt` en la procedencia, actualiza el check de período
  (`remaining`/`restart` arrancan en `occurred_at`; `manual` exige
  `successor_starts_at >= greatest(occurred_at, recorded_at)`), agrega `effectiveAt` al check de
  forma y al trigger de consistencia (coincidencia con `greatest(occurred_at, recorded_at)`); su
  `down` normaliza datos y restaura constraints/trigger de 0014 de forma segura. Tests reales
  cubren paridad memoria/Postgres, concurrencia, cadena, continuidad, capacity/transferencias,
  cobertura de sucesoras invoice, correcciones de fechas, historial temporal en `effectiveAt`,
  constraints SQL inválidos, RLS y migraciones up/down.

T10.14 publica eventos de reclamo, resolución, ejecución y terminación de cobertura:

- Core: `application/claims/claim-events.ts` con tópicos `warranty.claim-opened`,
  `warranty.claim-approved`, `warranty.claim-rejected`, `warranty.claim-cancelled`,
  `warranty.claim-resolved`, `warranty.resolution-revised`, `warranty.execution-confirmed` y
  `warranty.coverage-terminated` (`payloadVersion: 1`, `messageId`/`idempotencyKey`
  determinísticos, payload mínimo sin agregado ni `companyId`). `resolution-revised` incluye
  `claimStatus`/`version` resultantes y `executedQuantity`/`pendingQuantity` por línea (rechazadas
  0/0, clamp ≥0); `coverage-terminated` usa `messageId = coverage-terminated:<executionId>` y key
  `execution:<executionId>:coverage-terminated` sin concatenar dos IDs opacos. Los constructores y
  helpers puros de payload se exportan desde la API pública; `warranty.grant-registered`,
  `warranty.grant-activated`, `warranty.grant-cancelled` y `warranty.coverage-transferred`
  conservan su contrato.
- Semántica: `claim-approved` nunca implica ejecución/completitud (aprobar una reparación no la
  completa) y no se emite `execution-confirmed` en `approveClaim` ni en `startExecution`;
  `claim-resolved` se emite una sola vez por versión resultante con `cause` y `executionId`
  opcional; `execution-confirmed` se emite al confirmar ejecución o reemplazo (con
  `claimStatus`/`claimVersion` posteriores y, en reemplazo, `successorGrantId`/`transferId`);
  `coverage-terminated` solo aparece para efectos `terminate` de una ejecución confirmada, nunca
  para `preserve`, `transfer` ni aprobación. `startClaimReview` y `startExecution` no emiten
  eventos propios (documentado explícitamente, sin tópicos extra). La identidad de ejecución es
  `executionId` estable por parcial/entrega: dos parciales de la misma orden de trabajo con igual
  referencia y cantidad son hechos distintos si los `executionId` difieren; mismo `executionId`
  con mismo payload es replay y con distinto payload/referencia es conflicto tipado.
- Atomicidad e idempotencia: los `enqueue` se ejecutan dentro de la misma UoW/idempotencia que las
  escrituras de dominio, después de ellas; rollback, conflicto, validación fallida y replay no
  generan mensajes nuevos ni duplicados. `confirmReplacement` conserva en la misma transacción
  `grant-registered` del sucesor + `coverage-transferred` + `execution-confirmed` y, si completa,
  `claim-resolved`. Se reutiliza el outbox existente de la migración `0009`; la migración forward
  `0016_claim_execution_identity` reemplaza la unicidad total de referencia por un índice único parcial `where kind <> 'repair'` más un índice no único, sin editar
  migraciones previas. La correlación cross-flow de entrega de reemplazo con Billing reutiliza el
  índice único parcial `grants_source_fact_key` sobre `sourceFact` de la garantía sucesora: un
  hecho genérico `consumeBillingFact`/`registerGrant` con la misma clave comercial choca con la
  sucesora y devuelve `IDEMPOTENCY_KEY_CONFLICT` sin duplicar garantía/evento, mientras que si el
  genérico llegó primero `confirmReplacement` falla con
  `ClaimReplacementCommercialFactConflictError` y revierte ejecución/transferencia/sucesora/outbox.
- Persistencia y pruebas: los eventos de reclamo/resolución/ejecución/reemplazo se persisten en
  `warranty.outbox_message` con `producer = 'warranty'`, `payloadVersion = 1`, RLS forzada y
  visibilidad del coordinador; los tests reales cubren rollback de reclamo+outbox, replay sin
  duplicados, entrega fuera de orden con lease/backoff/requeue, y los tests core fijan payloads y
  ausencia de eventos en comandos inválidos o aprobación. La API pública expone los tópicos,
  builders y helpers de payload.
- Contrato de host: [`docs/host-adapter.md`](docs/host-adapter.md) documenta el catálogo v1 y las
  traducciones WorkOrder/Billing/Documents sin importar otros motores: aprobación de reparación no
  es completitud; WorkOrder ejecuta y Warranty solo guarda la referencia opaca
  `workorder/work-order` y un `executionId` opaco estable por parcial; Billing confirma el reembolso
  con `billing/refund-confirmation`, enruta entregas de reemplazo a `confirmReplacement` con
  `commercialFact` estable (no a `registerGrant`) y Warranty registra el hecho sin
  dinero/impuestos/facturas; Documents conserva binarios y Warranty solo usa `documentId` opaco;
  reglas de at-least-once sin orden global, dedupe en inbox durable, `payloadVersion` desconocido
  como fallo permanente, reintento de dependencias pendientes y reconciliación/compensación del
  host sin re-ejecutar acciones monetarias/físicas a ciegas. **No
  hay broker, worker ni integración real**: el host debe implementar el enrutamiento y wiring.

T10.15 completa la API pública y los read models paginados:

- **Fachada y superficie mínima**: `Warranty` y `createWarrantyEngine({ store, clock, idGenerator })`
  agrupan comandos y consultas explícitos por responsabilidad (`policies`, `assignments`, `grants`,
  `claims`, `facts`), validan el store/scope/DI y delegan en los comandos/queries existentes dentro
  de la UoW del store. La raíz de `@pazos-dev/warranty-core` exporta sólo fachada, DTOs, puertos
  públicos, catálogos literales, eventos, decoder Billing y errores; entidades, reglas,
  comandos/queries, mappers, stores y adaptadores internos quedan en el barrel interno no publicado
  `@pazos-dev/warranty-core/internal` (subpath técnico para tests y el adaptador PostgreSQL hermano;
  la API pública del paquete es la raíz `"."`). La raíz de `@pazos-dev/warranty-postgres` exporta sólo
  `PostgresWarrantyPolicyStore`, `WarrantyPostgresError` y los helpers de migraciones; `PgOutboxStore`
  dejó de ser export público. Ambos paquetes tienen tests de API que fijan la lista exacta de claves
  de runtime y prueban que la fachada funciona.
- **Paginación keyset y read models sin N+1**: contrato público `PageRequest`/`CursorPage` con
  `page { cursor?, limit?, total? }`, límite por omisión 50, máximo 100 y `total` opt-in; cursor
  opaco v1 base64url con checksum, colección, huella del filtro normalizado y del `CompanyScope`
  autorizado, con error tipado `PaginationError` (`InvalidPageCursorError`,
  `InvalidPageLimitError`, `InvalidPageRequestError`). El cursor no es portable entre empresas.
  `grants.listExpiringGrants` exige `at` explícito y el mismo `at` entre páginas; su saldo refleja
  las reservas activas en ese instante. Orden estable y comparación bytewise UTF-8 / `collate "C"`
  para `policies`/`applicable-policies` (`id`), `grants`/`coverage`/`expiring-grants`
  (`recordedAt,id`) y `claims` (`openedAt,id`); el cursor sólo aparece si hay más filas
  (`fetch limit+1`). `policies.listPolicies`, `policies.getApplicablePolicies`, `grants.listGrants`,
  `grants.listCoverage`, `grants.listExpiringGrants` y `claims.listClaims` proyectan DTOs planos sin
  `companyId` desde SQL parametrizado con RLS (JOIN para aplicabilidad y proyección en lotes para
  hechos derivados, sin rehidratar agregados ni N+1 por fila) y el adaptador en memoria tiene
  paridad de filtros, orden, cursores, total y errores. `getReplacementHistory({ grantId \| claimId })`
  consulta transferencias por grant fuente o por claim. Las consultas históricas internas
  (`PolicyQueries.listPolicies`, `GrantQueries.listGrants`, etc.) conservan su comportamiento para
  los tests existentes, salvo que `listExpiringGrants` también exige `at` en `GrantQueries`.
- **Rendimiento de read models (medido en T10.16)**: los listados PostgreSQL con estado derivado
  (`listGrants` con `status`, `listCoverage` con `status` y `listExpiringGrants`) usan scan por
  chunks de 250 filas; los filtros SQL-seguros ya se empujan y `status`/vigencia permanecen en la
  proyección de dominio compartida. `total: true` puede rescanear el conjunto por página. T10.16
  capturó `EXPLAIN ANALYZE` con `bench/src/scenarios/pg-read-models.mjs` y agregó la migración
  forward `0017` con índices de orden/cursor (`id COLLATE "C"`) para grants y claims; ver
  [`docs/integrator.md`](docs/integrator.md), [`bench/README.md`](bench/README.md) y
  [`docs/readiness.md`](docs/readiness.md).
- **Documentación de integrador**: [`docs/integrator.md`](docs/integrator.md) reúne composición
  core+memoria (tests internos) y PostgreSQL real, DI, grupos/métodos, convenciones de DTOs,
  filtros/cursor/límites/total y mapeo de errores, matriz de permisos del host (autenticación,
  actor auditado, evidencia/tenencia documental, `externalAuthorization`, coordinador outbox),
  resumen de migraciones `0001`–`0017`/RLS/roles/outbox y no-goals. El contrato de eventos y
  traducciones sigue en [`docs/host-adapter.md`](docs/host-adapter.md) y
  [`docs/readiness.md`](docs/readiness.md) se actualiza con la deuda resuelta.

Tests nuevos: fachada/cursor/read models en core y paridad real memoria/PostgreSQL con filtros,
recorrido de páginas con empates, `nextCursor` agotado, `total` opt-in, cursores alterados o de otro
filtro/colección, límites inválidos, aislamiento cross-tenant y ausencia de `companyId`.

T10.16 verifica el readiness final de release (sin publicar versión ni mergear):

- **E2E de release**: `packages/core/tests/application/release-readiness.test.mjs` (flujo consolidado
  por la fachada pública y fake en memoria: 5 unidades mixtas con reparación/reembolso
  terminate/preserve/reemplazo/rechazo, revisión tras ejecución, cadena y cambio de unidad,
  vencimiento previo a entrega, snapshots congelados, misma unidad issued/received, bisiesto,
  caducidad durante reclamo, factura/activación/pendiente/manual/import, devolución sin grant,
  inbox/outbox duplicado/fuera de orden/conflicto/rollback, concurrencia serializada e identidad
  durable de negocio) y `packages/postgres/tests/release-readiness.test.mjs` (mismos flujos
  cruzados contra PostgreSQL real/RLS, concurrencia entre reclamos, pérdida de ack/requeue, pool
  reutilizado sin fuga, FK compuestas/empresa y rol de aplicación). Los mínimos del plan quedan
  mapeados en [`docs/readiness.md`](docs/readiness.md); la retención TTL de idempotencia sin purge
  queda documentada como brecha explícita.
- **Benchmarks**: `bench/` suma `pg-claims-executions` (flujos end-to-end de reclamos,
  resoluciones, ejecuciones parciales y cadena de reemplazo con verificación de outbox) y
  `pg-read-models` (fachada pública paginada con cursor, `total` opt-in, filtros `status`/`at`,
  `listExpiringGrants` con `at` obligatorio, `listClaims` y aplicables) con captura de
  `EXPLAIN ANALYZE`. La migración forward `0017_read_model_cursor_indexes` agrega índices de
  orden/cursor para grants y claims con `down` seguro tras la evidencia de planes; las corridas
  finales 10k/100k/1M se generan sobre commit limpio con los comandos publicados en
  [`bench/README.md`](bench/README.md) y [`docs/readiness.md`](docs/readiness.md), sin SLO ni
  números inventados.
- **Documentación final**: [`docs/readiness.md`](docs/readiness.md) reúne la matriz T10.1–T10.16, el
  mapa E2E de mínimos, gates observados, límites de integraciones reales/TTL/rendimiento y checklist
  de release; [`docs/integrator.md`](docs/integrator.md) suma el esquema `0001`–`0017` y la
  evidencia de read models; [`docs/host-adapter.md`](docs/host-adapter.md) mantiene los contratos del
  host. **No se publicó versión, no se declaró release y no se mergeó nada.**

T10.10 incorpora el reclamo de garantía (`WarrantyClaim`) con siete estados, transiciones
explícitas, terminales sin reapertura, `closedAt` solo en terminales, versión optimista,
concurrencia condicional, evidencia auditada con historial y autorización externa opaca para
apertura tardía fuera de vigencia (sin falsificar fechas ni permitir garantías anuladas), exige que
la contraparte coincida con la garantía salvo autorización, valida cobertura histórica facturada
dentro de la vigencia efectiva para reclamos tardíos autorizados y usa fingerprints idempotentes
sobre evidencia cruda para que los valores por reloj no rompan el replay. Sus comandos idempotentes
y consultas filtradas (historial en un único snapshot `readHistory`) tienen paridad
memoria/PostgreSQL real, migración `0010` con RLS/constraints/triggers; su paginación por cursor
queda resuelta en T10.15. La consistencia de lecturas concurrentes se cierra en T10.16 con
`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;` por instantánea de lectura y pruebas reales de
estabilidad, anidamiento y concurrencia (`packages/postgres/tests/read-consistency.test.mjs`).

T10.11 incorpora resoluciones de reclamo y reservas de cobertura: revisiones inmutables
`ClaimResolution` con lineas tipadas `repair`/`replacement`/`refund`/`reject`/`other`, efecto de
cobertura compatible, suma exacta igual a la cantidad reclamada, linea unica de cantidad 1 en
reclamos de unidad y puntero vigente por reclamo. `reviseResolution` versiona el reclamo sin
transicion de estado y, en `approved`, libera y reserva cobertura en la misma unidad de trabajo;
`approveClaim` exige una resolucion vigente con linea efectiva y reserva cada linea no-reject;
`rejectClaim` exige una resolucion todo-reject sin reservas; `cancelClaim` libera las reservas
activas con auditoria. La entitlement se ancla en `claim.openedAt` y descuenta las reservas activas
de otros reclamos del mismo grant; las reservas guardan historia `active`/`released`/`consumed` y
el saldo `reserved`/`available` las refleja en `getCoverage`/listados. Una reserva esta activa en
`at` cuando `createdAt <= at` y `releasedAt` es nulo o posterior; en reclamos tardios autorizados
sobre garantias vencidas la reserva historica permanece activa y `available` se acota a cero o
positivo. La migracion forward `0011_claim_resolutions` persiste el puntero, revisiones, lineas y
reservas con RLS forzada, constraints, triggers de inmutabilidad/transicion y unicidad parcial de
reserva activa.

Las ejecuciones parciales (T10.12) y las transferencias de cobertura (T10.13) se documentan en los
bloques siguientes; el contrato de factura/activación es una
entrada del host: Billing no emite esos hechos en esta fase. El contrato de factura/activación es una
entrada del host: Billing no emite esos hechos en esta fase.

Los tests del core fijan la superficie de runtime, la fachada y los read models paginados, y el
comportamiento de los fundamentos, las políticas, asignaciones, snapshots, garantías, evidencia,
ciclo de vida, cobertura derivada, idempotencia local, decoder/mapping de hechos de Billing,
inbox, contratos de factura/activación, outbox y eventos versionados de garantías, reclamos,
resoluciones, ejecuciones, reemplazos y terminación de cobertura, más el E2E de readiness de Fase 3.
Los tests de `@pazos-dev/warranty-postgres` corren contra PostgreSQL real (cluster descartable local
o `WARRANTY_TEST_DATABASE_URL`) con rol de aplicación sin `BYPASSRLS` y cubren migraciones
up/down/reapply, constraints compuestas y cross-company, RLS sobre conexión reutilizada, rollback
transaccional, concurrencia de claves idempotentes y de versiones, y paridad con memoria para
políticas, grants, evidencia, ciclo de vida, inbox, outbox (lease, backoff, requeue y resumen del padre), eventos de reclamo/resolución/ejecución/reemplazo, reservas de cobertura, read models paginados memoria/PostgreSQL, E2E de readiness de Fase 3 y E2E de release readiness (`tests/release-readiness.test.mjs`) con migraciones `0001`–`0017`.

La guía de integración completa para hosts está en [`docs/integrator.md`](docs/integrator.md).

## Consistencia de lecturas concurrentes

- **Snapshot de lectura en PostgreSQL**: la fachada pública (`Warranty`), las queries históricas
  (`PolicyQueries`, `GrantQueries`, `ClaimQueries`) y los read models paginados corren sus lecturas
  dentro de `store.withReadSnapshot`/`PgSession.readSnapshot`. Cuando no hay una transacción abierta,
  la sesión ejecuta exactamente `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;` (sin parámetros),
  fija `app.company_id` con `set_config(..., true)` de forma transaccion-local y hace
  `commit`/`rollback` liberando la conexión (o descartándola si el rollback falla). Todas las
  lecturas de varios datasets (selección de grants, ciclo de vida, slices, reservas, ejecuciones,
  reclamos, historial y cobertura) comparten la misma foto de base de datos y RLS sigue activa.
- **Escrituras sin cambios**: `store.run` y los comandos conservan la transacción de escritura con
  `BEGIN` por defecto (READ COMMITTED); no se cambia el aislamiento de las escrituras.
- **Anidamiento y errores tipados**: una instantánea de lectura dentro de otra instantánea de
  lectura del mismo ámbito se une a la exterior (sin abrir otra transacción), y las llamadas
  anidadas de fachada/queries/read models también se unen. Una lectura que requiere snapshot dentro
  de una transacción de escritura falla con `WarrantyPostgresError` `ReadSnapshotConflictError`
  (nunca degrada silenciosamente a READ COMMITTED); una escritura (`run`/comando) dentro de una
  instantánea de solo lectura falla con `WarrantyPostgresError` `WriteInReadSnapshotError`.
- **Guía para hosts**: no envuelvan lecturas de la fachada dentro de `store.run` de escritura; usen
  las lecturas de la fachada directamente o `store.withReadSnapshot(async () => { ... })` cuando
  varias llamadas o páginas deban compartir una única foto consistente. El adaptador en memoria
  implementa `withReadSnapshot` como operación transparente serializada que preserva el
  comportamiento transaccional; los stores de compatibilidad sin ese método siguen funcionando con
  `run` acotado.
- **Tiempo de vida**: el snapshot vive hasta que termina el callback; mantenerlo abierto mucho tiempo
  retiene `xmin`/vacuum y una conexión del pool. Mantener las páginas y solicitudes acotadas, no
  aguardar I/O externo ni trabajo del host dentro del snapshot.

## Paquetes

| Paquete                               | Ruta                | Rol                                                                                                                                                                      |
| ------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@pazos-dev/warranty-core`            | `packages/core`     | Núcleo embebible: dominio puro y aplicación CQRS, sin framework, I/O ni base de datos                                                                                    |
| `@pazos-dev/warranty-postgres`        | `packages/postgres` | Adaptador PostgreSQL con schema `warranty`, migraciones versionadas, RLS y store de políticas, asignaciones, snapshots, grants, evidencia, ciclo de vida, inbox y outbox |
| `@pazos-dev/warranty-bench` (privado) | `bench`             | Benchmark reproducible de 7 escenarios de Fase 3/5 (seed 42, clúster descartable, planes EXPLAIN y reportes Markdown)                                                    |

`@pazos-dev/warranty-core` depende de `@pazos-dev/money` para cantidades exactas; `@pazos-dev/warranty-postgres`
depende del core y de `pg`.

## Decisiones aprobadas (DW1–DW12)

| ID   | Decisión                                                                                   |
| ---- | ------------------------------------------------------------------------------------------ |
| DW1  | Cantidad o unidad física, identificadores opacos y físicos genéricos opcionales            |
| DW2  | Modelo unificado `issued` / `received`, contraparte y reclamos independientes              |
| DW3  | Disparadores invoice / delivery / activation / manual, inicio diferido y vigencia derivada |
| DW4  | Políticas reutilizables, asignaciones independientes, versionado y snapshot congelado      |
| DW5  | Continuidad `remaining` / `restart` / `manual`, reemplazos parciales y cadena de sucesores |
| DW6  | Siete estados de reclamo, historial, transiciones explícitas y concurrencia                |
| DW7  | Resoluciones tipadas con líneas, revisiones y ejecuciones parciales idempotentes           |
| DW8  | Alta manual, importación y custom, cuatro orígenes, evidencia externa y auditoría          |
| DW9  | Core independiente, CQRS, PostgreSQL modular, schema `warranty`, RLS y UoW                 |
| DW10 | Integración híbrida vía host, outbox/inbox y contratos versionados sin broker              |
| DW11 | Fachada modular, comandos explícitos, DTO y queries tipados                                |
| DW12 | TDD incremental, skill obligatoria, gates, benchmarks y verificación observada             |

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
- [`docs/integrator.md`](docs/integrator.md) — composición de la fachada, DI, DTOs, filtros/cursor,
  matriz de permisos del host, mapeo de errores, esquema `0001`–`0017` y superficie pública exportada.
- [`docs/readiness.md`](docs/readiness.md) — matriz final T10.1–T10.16, mapa E2E de mínimos,
  benchmarks reproducibles, límites y checklist de release (sin publicar ni mergear).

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
