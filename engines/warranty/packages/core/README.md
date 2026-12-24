# @pazos-dev/warranty-core

Núcleo embebible del motor de garantías Warranty: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. En T10.2 contiene los fundamentos de dominio y los puertos base; todavía no
hay políticas, asignaciones, garantías, reclamos, resoluciones, ejecuciones ni persistencia.

- Dependencia autorizada: `@pazos-dev/money` para cantidades exactas (`Decimal`).
- Errores base `DomainError` y `ApplicationError`, más un error por concepto con constructores
  nombrados.
- Identificadores opacos sin normalización (`PolicyId`, `AssignmentId`, `GrantId`, `ClaimId`,
  `SellableId`, `CounterpartyId`, `UnitId`).
- `Quantity` exacta y estrictamente positiva (`Decimal`, unidad `Quantity.one()`), `Term` entero
  positivo con calendario UTC y clamp de fin de mes/bisiesto, y `InstantRules` para instantes
  explícitos sin leer el reloj.
- `PhysicalReference` como snapshot congelado de `{ type, value }` opcionales, `Direction` inmutable
  (`issued` / `received`) con `DirectionRules`, y `CompanyScope` autorizado por el host.
- Puertos de aplicación sólo como interfaces: `Clock`, `IdGenerator` y `UnitOfWork`.

La superficie pública completa se agrega por task según
[`odd/tasks/warranty.md`](../../odd/tasks/warranty.md); las policies, asignaciones, grants,
reclamos y el adaptador PostgreSQL llegan en tasks posteriores.

## Tests

`node:test` sobre `dist/` (`tests/**/*.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/warranty-core run build
pnpm --filter @pazos-dev/warranty-core run test
```

El hub del motor y los contratos transversales están en el
[README de Warranty](../../README.md).
