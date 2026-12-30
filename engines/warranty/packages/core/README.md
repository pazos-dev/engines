# @pazos-dev/warranty-core

Núcleo embebible del motor de garantías Warranty: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. En T10.16 contiene los fundamentos de dominio, las políticas versionadas y
sus asignaciones con snapshots congelados, las garantías otorgadas/recibidas con evidencia e
idempotencia local, su ciclo de vida con activación diferida, vigencia derivada, correcciones
auditadas, anulación y consultas de cobertura, el consumo de hechos de Billing con decoder v1,
inbox, contratos de factura/activación, outbox transaccional con eventos versionados de garantías,
reclamos, resoluciones, ejecuciones parciales, transferencias de reemplazo, la fachada pública
`Warranty`/`createWarrantyEngine` con read models paginados y el adaptador funcional en memoria; la
persistencia PostgreSQL vive en el paquete hermano `@pazos-dev/warranty-postgres`.

- Dependencia autorizada: `@pazos-dev/money` para cantidades exactas (`Decimal`).
- Errores base `DomainError` y `ApplicationError`, más un error por concepto con constructores
  nombrados (`PolicyError`, `AssignmentError`, `PolicyApplicationError`,
  `AssignmentApplicationError`).
- Identificadores opacos sin normalización (`PolicyId`, `AssignmentId`, `GrantId`, `ClaimId`,
  `SellableId`, `CounterpartyId`, `UnitId`).
- `Quantity` exacta y estrictamente positiva (`Decimal`, unidad `Quantity.one()`), `Term` entero
  positivo con calendario UTC y clamp de fin de mes/bisiesto, y `InstantRules` para instantes
  explícitos sin leer el reloj.
- `PhysicalReference` como snapshot congelado de `{ type, value }` opcionales, `Direction` inmutable
  (`issued` / `received`) con `DirectionRules`, y `CompanyScope` autorizado por el host.
- Dominio de políticas y asignaciones: `WarrantyPolicy` (campos inmutables, versión monotónica en
  toda mutación, incluida la baja/reactivación lógica), `PolicyCoverage` (descripción e inclusiones/exclusiones de
  texto no vacío, sin decisiones automáticas), `WarrantyPolicySnapshot` (copia congelada con
  `policyId`/`policyVersion` cuando corresponde, `schemaVersion` propio, condiciones completas y
  `tracking` `quantity` | `unit`, o snapshot custom autorizado con `customActorId` y `customReason`
  sin política ficticia) y `WarrantyPolicyAssignment` (general o por tercero, sin importar Catalog).
  El `tracking` se elige al crear el snapshot y no forma parte de la política; la identidad del
  snapshot es política+versión+tracking, así una misma versión sirve a sujetos por cantidad o por
  unidad (DW1). `createPolicySnapshot` devuelve el snapshot existente equivalente y rechaza con
  `PolicyInactiveError` crear uno nuevo sobre una política inactiva; `getPolicySnapshot` consulta por
  política, versión y tracking.
- Dominio de garantías y evidencia: `WarrantyGrant` inmutable (identidad `GrantId`, dirección
  `issued`/`received`, sujeto `WarrantySubject` por cantidad exacta o unidad con cantidad implícita
  uno y referencias físicas opacas opcionales, `CounterpartyId`, snapshot congelado, origen
  `billing | manual | replacement | import`, fechas sin inventar pendientes, `GrantSourceFact` para
  dedupe durable por productor/clase/hecho/línea/unidad y auditoría `actorId`/`reason`), y
  `EvidenceReference` con kinds `purchase-proof | photo | video | technical-report | serial-proof |
other`, validación, unicidad de documento dentro del grant y agregado/retiro con historial en el
  adaptador. `WarrantyPolicySnapshot.custom` y `WarrantyPolicySnapshot.fromJSON`/`toJSON` sostienen
  snapshots a medida y persistencia congelada.
- Ciclo de vida de garantías (T10.6): hechos append-only `GrantActivationFact`,
  `GrantDateCorrection` y `GrantCancellation` que no mutan el grant ni su snapshot. La vigencia se
  deriva en UTC con `[startsAt, endsAt)` reutilizando `Term`; fechas nulas/desconocidas y futuras
  quedan `pending` con motivo sin sustituciones por el reloj, y los estados efectivos son `pending`,
  `active`, `expired` o `cancelled` sin columna mutable ni cron. `GrantRules.deriveState` usa los
  hechos registrados hasta el instante consultado para consulta histórica; la activación es
  idempotente (replay exacto sin cambios, conflicto tipado ante otro hecho/fecha y corrección
  auditada), las entregas parciales son grants independientes y la anulación es terminal con actor
  y motivo. `GrantDateCorrectionGuard` queda como punto de extensión para bloquear correcciones
  cuando T10.10+ implemente reclamos/ejecuciones incompatibles.
- Aplicación CQRS: `PolicyCommands`, `AssignmentCommands`, `PolicyQueries`, `GrantCommands`
  (`registerGrant`, `registerManualGrant`, `registerCustomGrant`, `importGrant`, `addEvidence`,
  `removeEvidence`, `activateGrant`, `correctGrantDates`, `cancelGrant`) y `GrantQueries`
  (`getGrant`, `listGrants` con filtro por estado derivado e instante, `getCoverage`, `listCoverage`,
  `listExpiringGrants`, `findGrantsByUnit`, `findGrantsByPhysicalReference`), DTOs planos sin
  `companyId` con fechas ISO UTC, cantidades decimales string e historial de ciclo de vida, puertos
  de repositorio y `IdempotencyStore` más `Clock`, `IdGenerator` y `UnitOfWork`. `getCoverage`
  devuelve estado derivado en un instante, intervalo efectivo y saldo exacto (`granted`, `pending`,
  `reserved` como suma exacta de reservas activas en ese instante, `available` acotado a cero o
  positivo, `transferred`/`terminated` en cero hasta T10.12/T10.13). Una reserva está activa en
  `at` cuando `createdAt <= at` y `releasedAt` es nulo o posterior a `at`; los reclamos tardíos
  autorizados sobre garantías vencidas reservan cobertura histórica facturada y la mantienen activa
  aunque el saldo disponible base sea cero (siempre no negativo).
  La asignación masiva es idempotente por clave lógica política+sellable+tercero; las consultas de
  aplicabilidad filtran por dirección y devuelven candidatos generales y de tercero con
  especificidad explícita sin elegir una política automáticamente. El alta billing deduplica por
  hecho de origen durable (no solo documento); manual/custom usan `idempotencyKey` explícita y
  `actorId`+`reason`, sin depender de Billing; importación separa fechas históricas de `recordedAt` y
  exige hecho verificado para `expired`/`annulled`. Replays devuelven el mismo grant y un conflicto
  de payload falla con `IdempotencyError` (`IDEMPOTENCY_KEY_CONFLICT`).
- Consumo de hechos de Billing (T10.7): `decodeBillingWarrantyGrantRequested` valida el sobre
  durable y el payload v1 de `billing.warranty-grant-requested` (eventKind, deliveryId/receiptId/
  returnId, cantidad decimal string, unitIds de una unidad solo con tracking `unit`, occurredAt
  ISO/null, campos nulos y `warrantyPolicy` opaco con tracking/policyId/policyVersion/extras);
  errores tipados `WarrantyIntegrationError` con clasificación `pending`/`permanent` (`Unsupported
WarrantyTopicError`, `UnsupportedWarrantyPayloadVersionError`, `UnsupportedWarrantyEventKindError`,
  `InvalidWarrantyEnvelopeError`, `InvalidWarrantyFactError`, `InvalidWarrantySnapshotError` y los
  pendientes de sellable/snapshot/grant). `WarrantyFactCommands.consumeBillingFact` aplica el
  mapeo del host (entregas/servicio → grant issued; recepción → grant received; devoluciones →
  resultado `no-grant`/`return-fact` sin grant), resuelve snapshots congelados completos traídos en
  el mensaje o almacenados por `policyId`/`policyVersion`/`tracking` (nunca la política actual) y
  registra el inbox en la misma unidad de trabajo: replay por fingerprint, conflicto tipado
  (`IDEMPOTENCY_KEY_CONFLICT`), dedupe durable por hecho de origen, rollback de pendientes y
  resultado guardado para el replay. `GrantCommands.activateFromInvoiceFact` y
  `activateFromActivationFact` son contratos host explícitos con `grantId`, `factId`, fecha real,
  slice cantidad/unidad y clave idempotente estable sobre la lógica de activación existente; no
  asumen que Billing emita esos hechos.
- Outbox y eventos (T10.8): `OutboxStore` en `application/shared/outbox` con sobre validado
  (`payloadVersion` entero positivo obligatorio), errores propios y protocolo de entregas por
  consumidor (lease, intentos, backoff exponencial, requeue manual y resumen derivado del padre).
  `buildGrantRegisteredEvent`, `buildGrantActivatedEvent` y `buildGrantCancelledEvent` producen
  mensajes determinísticos `warranty.grant-registered`/`-activated`/`-cancelled` con
  `payloadVersion: 1`, payload mínimo sin agregado/snapshot y claves idempotentes por hecho; solo se
  encolan cuando el alta, activación con fecha concreta o anulación se crea en la misma unidad de
  trabajo, nunca en replay ni para activaciones pendientes.
- Reclamos (T10.10): `WarrantyClaim` inmutable con `ClaimId`, `GrantId`, `CounterpartyId`,
  `Quantity` exacta (unidad exactamente uno), descripción, evidencia `EvidenceReference`, estado
  persistido de siete valores (`open`, `inReview`, `approved`, `inExecution`, `resolved`,
  `rejected`, `cancelled`), actor, `openedAt`/`closedAt`, versión optimista, `relatedClaimId`
  opcional, autorización externa opaca `{reference, reason, evidenceDocumentId}` para aperturas
  tardías y historial append-only `ClaimTransition` con `externalAuthorization` opcional. La tabla
  completa de transiciones vive en `ClaimRules`/`CLAIM_TRANSITIONS`: `resolved`/`rejected`/
  `cancelled` son terminales sin reapertura ni cambios, `closedAt` solo existe en terminales,
  `approved -> resolved` exige confirmación explícita de ejecución inmediata y `inExecution ->
cancelled` exige prueba de que nada irreversible ocurrió y se liberó lo pendiente (si no,
  compensación auditada). `ClaimCommands` (`openClaim`, `startClaimReview`, `approveClaim`,
  `rejectClaim`, `cancelClaim`, `addClaimEvidence`, `removeClaimEvidence`) valida la garantía y su
  cobertura efectiva en `openedAt` con `resolveCoverageState`/hechos/slices, exige que la contraparte
  coincida con la de la garantía salvo autorización externa explícita, permite apertura tardía
  autorizada y usa cobertura histórica facturada dentro de la vigencia efectiva (suma exacta de
  slices con `occurredAt <= endsAt` y `recordedAt <= openedAt`; en garantías no-invoice, la cantidad
  otorgada), mantiene válidas las transiciones posteriores al vencimiento, exige `expectedVersion`
  con conflicto tipado `ClaimVersionConflictError` y claves idempotentes cuyo fingerprint usa la
  evidencia cruda (metadatos omitidos como `null`) para que los valores por reloj no alteren el
  replay; no crea ejecuciones (T10.12) ni eventos de outbox de reclamos (T10.14).
  `ClaimQueries` (`getClaim`, `listClaims` con filtros
  grantId/status/counterpartyId/openedAt/relatedClaimId y orden estable openedAt+id con límite/offset,
  `getClaimHistory` leyendo `ClaimRepository.readHistory` en un único snapshot con transiciones y
  altas/bajas de evidencia ordenadas, `getResolution` y `listResolutionRevisions` para la revision
  vigente e historial inmutable) devuelven DTOs planos sin `companyId`; `getClaim`/`listClaims`
  incluyen opcionalmente `currentResolutionRevision`.
- Resoluciones y reservas (T10.11): `ClaimResolution` es una revision inmutable con lineas
  `ResolutionLine` discriminadas (`repair`, `replacement`, `refund`, `reject`, `other`), cantidad
  exacta positiva, efecto de cobertura compatible (`preserve`/`transfer`/`terminate`), `lineId`
  explicito o ordinal determinista, descripcion obligatoria para `reject`/`other` y notas
  opcionales; la suma exacta de todas las lineas debe igualar la cantidad reclamada y un reclamo de
  unidad solo admite una linea de cantidad 1. `ClaimCommands.reviseResolution` permite revisar en
  `open`/`inReview`/`approved` (no en `inExecution` ni terminales), incrementa la version del
  reclamo sin agregar transicion de estado, conserva revisiones historicas y mueve el puntero
  vigente; en `approved` libera las reservas activas previas y reserva solo las lineas no-reject
  efectivas en la misma unidad de trabajo, rechazando una revision todo-reject. `approveClaim`
  exige una resolucion vigente con al menos una linea efectiva y reserva la cantidad efectiva;
  `rejectClaim` exige que todas las lineas sean `reject` y no reserva; `cancelClaim` libera las
  reservas activas con actor, motivo e instante antes de la transicion. La entitlement se ancla en
  `claim.openedAt`: garantia activa usa la cobertura efectiva disponible en ese instante (sin
  descuento de reservas) menos las reservas activas de otros reclamos del mismo grant; garantia
  vencida con autorizacion externa usa la cobertura historica facturada (`occurredAt <= endsAt` y
  `recordedAt <= openedAt`, unidad 1 si hay algun slice, no-invoice la cantidad otorgada);
  canceladas/anuladas se rechazan como antes. Las reservas `CoverageReservation` guardan historia
  `active`/`released`/`consumed` (T10.11 solo libera `active -> released`) y el detalle de saldo
  `reserved`/`available` se expone en `GrantCoverageDto`.
- Adaptador en memoria: `InMemoryWarrantyPolicyStore`, fijado a un `CompanyScope`, con transacción
  por copia, transacciones anidadas, rollback ante error, idempotencia local y aislamiento por
  empresa; también implementa `WarrantyGrantStore` para grants y evidencia y expone `inbox` y
  `outbox` con paridad transaccional. `withReadSnapshot` serializa la lectura con la cola de
  transacciones y se une a una transacción ya abierta, preservando el comportamiento existente.
- Consistencia de lecturas concurrentes: las lecturas de la fachada, las queries históricas y los
  read models ejecutan el trabajo con `runWithReadSnapshot`, que usa `store.withReadSnapshot` si
  existe y cae a `run` acotado en fakes de compatibilidad. En PostgreSQL la instantánea de solo
  lectura usa `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;`, se anida uniendo a la exterior y
  falla tipado si intenta leerse dentro de una escritura o escribirse dentro de la instantánea; en
  memoria es una operación transparente serializada que conserva la consistencia transaccional.

La superficie pública completa se consolidó en T10.15 y la verificación de release en T10.16 según
[`odd/tasks/warranty.md`](../../odd/tasks/warranty.md); el E2E consolidado de release vive en
`tests/application/release-readiness.test.mjs` y el estado observado en
[`docs/readiness.md`](../../docs/readiness.md).

- **Fachada y API pública (T10.15)**: `Warranty` y `createWarrantyEngine({ store, clock, idGenerator })`
  exponen grupos explícitos `policies`, `assignments`, `grants`, `claims` y `facts` que delegan en
  comandos/queries existentes y en read models paginados. La raíz exporta sólo fachada, DTOs,
  puertos públicos, catálogos literales, eventos, decoder Billing y errores; entidades, reglas,
  comandos/queries, mappers, `InMemoryWarrantyPolicyStore` y helpers de proyección viven en el
  barrel interno `@pazos-dev/warranty-core/internal` (`exports` reserva `"."` para la API pública y
  `"./internal"` sólo para el adaptador PostgreSQL hermano/tests). Los tests
  de API fijan la lista exacta de claves de runtime y prueban la fachada.
- **Read models paginados**: `policies.listPolicies`, `policies.getApplicablePolicies`,
  `grants.listGrants`, `grants.listCoverage`, `grants.listExpiringGrants` y `claims.listClaims`
  aceptan `page { cursor?, limit?, total? }` (default 50, máximo 100, `total` opt-in) y devuelven
  `CursorPage<T>` con `nextCursor` sólo si hay más filas. El cursor v1 es base64url opaco con
  checksum y huella de colección/filtro normalizado/empresa autorizada; no es portable entre
  empresas y cursores alterados, de otra colección/orden, de otro filtro o de otra empresa fallan
  con `PaginationError` (`InvalidPageCursorError`), límites inválidos con
  `InvalidPageLimitError` y páginas mal formadas con `InvalidPageRequestError`, sin modificar
  estado. `grants.listExpiringGrants` exige `at` explícito y el mismo `at` entre páginas; su saldo
  incluye reservas activas en ese instante. El orden es estable con comparación bytewise UTF-8 /
  `collate "C"`: `id` para políticas y aplicables, `(recordedAt,id)` para grants/cobertura/expiración
  y `(openedAt,id)` para reclamos. Las proyecciones de cobertura comparten una lógica pura entre
  memoria y PostgreSQL (sin rehidratar agregados) y `getReplacementHistory({ grantId \| claimId })`
  consulta transferencias por grant fuente o claim. Los DTOs de lectura no exponen `companyId` ni
  entidades; los métodos históricos internos de `PolicyQueries`/`GrantQueries`/`ClaimQueries`
  conservan su comportamiento, salvo que `listExpiringGrants` también exige `at` en `GrantQueries`.
  Los listados con estado derivado usan chunks de 250 en PostgreSQL; T10.16 midió y agregó los
  índices de cursor/orden de la migración `0017` (ver `docs/readiness.md`, `docs/integrator.md` y
  `bench/README.md`).

## Tests

`node:test` sobre `dist/` (`tests/**/*.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/warranty-core run build
pnpm --filter @pazos-dev/warranty-core run test
```

El hub del motor, la guía de integración
([`docs/integrator.md`](../../docs/integrator.md)), el reporte final de readiness
([`docs/readiness.md`](../../docs/readiness.md)), los E2E reales PostgreSQL del adaptador y el
benchmark reproducible ([`bench/`](../../bench/README.md)) están documentados en el
[README de Warranty](../../README.md).

- Ejecuciones parciales (T10.12): `WarrantyExecution` inmutable con `ExecutionReference` opaca y
  contrato por kind exportado (`EXECUTION_REFERENCE_CONTRACTS`): `repair` usa
  `workorder`/`work-order`, `refund` usa `billing`/`refund-confirmation` y `other` usa
  `host`/`evidence`; una referencia de otro kind o fuente falla con
  `ExecutionReferenceContractError`. `startExecution`/`confirmExecution` son idempotentes, con
  confirmación parcial por línea, cantidad exacta, `executionId` obligatorio y estable (mismo
  `executionId` con mismo payload es replay y con payload/referencia distinta es
  `ExecutionFactConflictError`; solo la referencia `repair` `work-order` repite entre parciales,
  mientras `refund-confirmation`/`evidence` son de uso único por empresa entre reclamos; los helpers `resolutionRevisedPayload`/`buildResolutionRevisedEvent` conservan el overload legado de 1 argumento y `confirmReplacement` omite `commercialFact` ausente en el fingerprint), efectos
  `preserve`/`terminate` sobre reservas, instante efectivo `max(occurredAt, recordedAt)`, liquidación
  de reservas hasta el máximo efectivo de todas las ejecuciones de la línea, progresión
  `approved→inExecution→resolved` (o resolución inmediata) solo al completar líneas efectivas,
  revisión tras ejecuciones conservando ejecutadas y calculando pendientes con ejecuciones
  efectivas al instante de revisión (mantiene reservas por ejecuciones futuras aunque resuelva),
  capacidad que resta terminaciones globales al compromiso sin doble contar lo ejecutado, guardas
  de cancelación y consulta `getClaimExecutions`; `replacement` diferido a T10.13 y eventos de
  reclamo a T10.14.

- Transferencia por reemplazo (T10.13): `CoverageTransfer`, `ReplacementProvenance` (con
  `effectiveAt` persistido), `confirmReplacement` parcial/total con referencia opaca
  `host/replacement-delivery`, sucesor `replacement` con snapshot congelado copiado, continuidad
  contractual DW5 desde la entrega real (`remaining` arranca en `occurredAt` y conserva el `endsAt`
  original; `restart` arranca en `occurredAt` con `term.endsAt(occurredAt)`; `manual` exige
  `startsAt >= effectiveAt`) y disponibilidad efectiva combinada `effectiveStart =
max(startsAt corregido por ciclo de vida, effectiveAt)` con `effectiveEnd = endsAt corregido`
  (`effectiveAt = max(occurredAt, recordedAt)` reduce la original en ese instante y deja la sucesora
  `pending`/0 antes, `active`/completa dentro y `expired`/0 al vencer o con ventana vacía; una
  cancelación prevalece y las correcciones de fechas se respetan históricamente), sucesoras
  `startsOn: invoice` con cobertura derivada de la ventana de continuidad (sin slices, `pending =
0`, disponible total dentro de la ventana), original intacto con `transferred` incremental y
  estado terminal `replaced`/`terminated` cuando `transferred + terminated` agota la cobertura
  activa, capacidad de apertura/aprobación/revisión y reclamos tardíos descontando transferencias
  efectivas (sin doble contar reservas ejecutadas), revalidación de saldo fuente en
  `confirmReplacement`, guardas de cadena/ciclo, liquidación de reserva y eventos
  `grant-registered` + `coverage-transferred` en la misma UoW; `commercialFact` opcional se guarda
  como `sourceFact` de la sucesora para correlacionar la entrega con un hecho comercial de Billing
  (el hecho genérico con la misma clave choca con `IDEMPOTENCY_KEY_CONFLICT` y no duplica la
  garantía; si el genérico ya existe, `confirmReplacement` falla con
  `ClaimReplacementCommercialFactConflictError` y revierte todo).
- Eventos de reclamos y ejecuciones (T10.14): `application/claims/claim-events.ts` publica
  `warranty.claim-opened/approved/rejected/cancelled/resolved`, `warranty.resolution-revised`,
  `warranty.execution-confirmed` y `warranty.coverage-terminated` con `payloadVersion: 1`,
  ids/claves determinísticos y payload mínimo sin `companyId`; `resolution-revised` incluye
  `claimStatus`/`version` y `executedQuantity`/`pendingQuantity` por línea, y
  `coverage-terminated` identifica solo por `executionId` (`coverage-terminated:<executionId>` /
  `execution:<executionId>:coverage-terminated`) para no colisionar IDs opacos con separadores.
