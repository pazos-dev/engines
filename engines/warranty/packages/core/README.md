# @pazos-dev/warranty-core

Núcleo embebible del motor de garantías Warranty: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. En T10.5 contiene los fundamentos de dominio, las políticas versionadas y sus
asignaciones con snapshots congelados, las garantías otorgadas/recibidas con evidencia e idempotencia
local, los comandos/consultas y un adaptador funcional en memoria; todavía no hay activación/vigencia
derivada, reclamos, resoluciones, ejecuciones, transferencias ni persistencia PostgreSQL en este
paquete.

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
- Aplicación CQRS: `PolicyCommands`, `AssignmentCommands`, `PolicyQueries`, `GrantCommands`
  (`registerGrant`, `registerManualGrant`, `registerCustomGrant`, `importGrant`, `addEvidence`,
  `removeEvidence`) y `GrantQueries` (`getGrant`, `listGrants`, `findGrantsByUnit`), DTOs planos sin
  `companyId`, puertos de repositorio y `IdempotencyStore` más `Clock`, `IdGenerator` y `UnitOfWork`.
  La asignación masiva es idempotente por clave lógica política+sellable+tercero; las consultas de
  aplicabilidad filtran por dirección y devuelven candidatos generales y de tercero con
  especificidad explícita sin elegir una política automáticamente. El alta billing deduplica por
  hecho de origen durable (no solo documento); manual/custom usan `idempotencyKey` explícita y
  `actorId`+`reason`, sin depender de Billing; importación separa fechas históricas de `recordedAt` y
  exige hecho verificado para `expired`/`annulled`. Replays devuelven el mismo grant y un conflicto
  de payload falla con `IdempotencyError` (`IDEMPOTENCY_KEY_CONFLICT`).
- Adaptador en memoria: `InMemoryWarrantyPolicyStore`, fijado a un `CompanyScope`, con transacción
  por copia, transacciones anidadas, rollback ante error, idempotencia local y aislamiento por
  empresa; también implementa `WarrantyGrantStore` para grants y evidencia.

La superficie pública completa se agrega por task según
[`odd/tasks/warranty.md`](../../odd/tasks/warranty.md); la activación/vigencia, reclamos,
resoluciones, ejecuciones y transferencias llegan en tasks posteriores (T10.6+).

## Tests

`node:test` sobre `dist/` (`tests/**/*.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/warranty-core run build
pnpm --filter @pazos-dev/warranty-core run test
```

El hub del motor y los contratos transversales están en el
[README de Warranty](../../README.md).
