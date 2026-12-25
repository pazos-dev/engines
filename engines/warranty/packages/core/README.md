# @pazos-dev/warranty-core

Núcleo embebible del motor de garantías Warranty: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. En T10.7 contiene los fundamentos de dominio, las políticas versionadas y sus
asignaciones con snapshots congelados, las garantías otorgadas/recibidas con evidencia e idempotencia
local, su ciclo de vida con activación diferida, vigencia derivada, correcciones auditadas,
anulación y consultas de cobertura, el consumo de hechos de Billing con decoder v1, inbox,
contratos de factura/activación y outbox transaccional con eventos versionados de garantías, más un
adaptador funcional en memoria; todavía no hay reclamos, resoluciones, ejecuciones, transferencias
ni persistencia PostgreSQL en este paquete.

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
  devuelve estado derivado en un instante, intervalo efectivo y saldo exacto (`granted`, `available`
  y `reserved`/`transferred`/`terminated` en cero hasta que T10.11+ implemente consumo de cobertura).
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
- Adaptador en memoria: `InMemoryWarrantyPolicyStore`, fijado a un `CompanyScope`, con transacción
  por copia, transacciones anidadas, rollback ante error, idempotencia local y aislamiento por
  empresa; también implementa `WarrantyGrantStore` para grants y evidencia y expone `inbox` y
  `outbox` con paridad transaccional.

La superficie pública completa se agrega por task según
[`odd/tasks/warranty.md`](../../odd/tasks/warranty.md); el outbox publishing llega en T10.8, y los
reclamos, resoluciones, ejecuciones y transferencias en T10.10–T10.14.

## Tests

`node:test` sobre `dist/` (`tests/**/*.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/warranty-core run build
pnpm --filter @pazos-dev/warranty-core run test
```

El hub del motor, el reporte de readiness de Fase 3
([`docs/readiness.md`](../../docs/readiness.md)), el E2E real PostgreSQL del adaptador y el baseline de
benchmark ([`bench/`](../../bench/README.md)) están documentados en el
[README de Warranty](../../README.md).
