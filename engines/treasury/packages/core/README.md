# @pazos-dev/treasury-core

Núcleo embebible del motor de tesorería Treasury: dominio puro, aplicación CQRS y adaptador en
memoria, sin framework, I/O ni base de datos.

- Dominio (`src/domain/settlement`): `Account` (`cash` | `bank`), `Payment` y `Receipt` con clave
  idempotente, `Allocation` sobre pago o cobro con tope de disponible y saldo de obligación,
  `Cancellation` inversa con motivo, `Reconciliation` manual y `DerivedBalance`. Semántica compartida
  en `src/domain/shared` (DomainError, CompanyScope, reglas de texto/fecha/moneda, paginación,
  IdempotencyLog y re-export del kernel `@pazos-dev/money`).
- Aplicación (`src/application/settlement`): `SettlementCommands` (`registerAccount`, `closeAccount`,
  `registerPayment`, `registerReceipt`, `recordAllocation`, `cancelMovement`, `reconcileMovement`),
  `SettlementQueries` (`derivedBalance`, `movements`, `movementAvailability`, `reconciliationStatus`)
  y puertos en `ports.ts` expresados en términos de dominio. Idempotencia y outbox versionado
  (`payloadVersion: 1`) viven en `src/application/shared` y se persisten en la misma UoW.
- Adaptador en memoria (`src/adapters/memory`): `createMemorySettlementStore` implementa todos los
  puertos con paridad respecto de PostgreSQL, aislado por `CompanyScope`.

Los detalles de modelo, comandos, puertos, eventos, errores y frontera con Billing/host están en el
[README de Treasury](../../README.md) y en el [plan](../../odd/tasks/treasury.md).

## Tests

`node:test` sobre `dist/` (`tests/**/*.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/treasury-core run build
pnpm --filter @pazos-dev/treasury-core run test
```
