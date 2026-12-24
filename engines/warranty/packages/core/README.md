# @pazos-dev/warranty-core

Núcleo embebible del motor de garantías Warranty: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. En T10.3 contiene los fundamentos de dominio, las políticas versionadas y sus
asignaciones con snapshots congelados, los comandos/consultas y un adaptador funcional en memoria;
todavía no hay garantías, reclamos, resoluciones, ejecuciones ni persistencia PostgreSQL.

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
  `policyId`, `policyVersion`, `schemaVersion` propio, condiciones completas y `tracking`
  `quantity` | `unit`) y `WarrantyPolicyAssignment` (general o por tercero, sin importar Catalog). El
  `tracking` se elige al crear el snapshot y no forma parte de la política; la identidad del snapshot
  es política+versión+tracking, así una misma versión sirve a sujetos por cantidad o por unidad
  (DW1). `createPolicySnapshot` devuelve el snapshot existente equivalente y rechaza con
  `PolicyInactiveError` crear uno nuevo sobre una política inactiva; `getPolicySnapshot` consulta por
  política, versión y tracking.
- Aplicación CQRS: `PolicyCommands`, `AssignmentCommands`, `PolicyQueries`, DTOs planos sin
  `companyId` y puertos de repositorio más `Clock`, `IdGenerator` y `UnitOfWork`. La asignación
  masiva es idempotente por clave lógica política+sellable+tercero; las consultas de aplicabilidad
  filtran por dirección y devuelven candidatos generales y de tercero con especificidad explícita
  sin elegir una política automáticamente.
- Adaptador en memoria: `InMemoryWarrantyPolicyStore`, fijado a un `CompanyScope`, con transacción
  por copia, rollback ante error y aislamiento por empresa.

La superficie pública completa se agrega por task según
[`odd/tasks/warranty.md`](../../odd/tasks/warranty.md); las garantías, reclamos, resoluciones y
ejecuciones llegan en tasks posteriores.

## Tests

`node:test` sobre `dist/` (`tests/**/*.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/warranty-core run build
pnpm --filter @pazos-dev/warranty-core run test
```

El hub del motor y los contratos transversales están en el
[README de Warranty](../../README.md).
