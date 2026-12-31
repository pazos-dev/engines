# testing

## The stack in this repo

- Node's built-in test runner, not Vitest: `node:test` plus `node:assert/strict`.
- Files: `packages/<pkg>/tests/**/*.test.mjs`, named after what they cover
  (`tests/domain/payment.test.mjs`, `tests/domain/payment-errors.test.mjs`,
  `tests/public-api.test.mjs`).
- Suite discovery is `packages/<pkg>/scripts/run-tests.mjs`; it fails the package when `tests/` is
  empty.
- Tests import the built package (`from '../dist/index.js'`), so **build before testing**:

  ```bash
  pnpm --filter @pazos-dev/treasury-core run build
  pnpm --filter @pazos-dev/treasury-core run test
  pnpm --filter @pazos-dev/treasury-postgres run build
  pnpm --filter @pazos-dev/treasury-postgres run test
  # or from the repository root
  pnpm check
  ```

- Test names are English sentences describing behavior, as the existing suite does. Comments inside
  the test, when needed, follow the same Spanish-without-accents style as the sources.
- In T8.1 both suites only pin the empty runtime surface and need no database. Persistence tests
  added by later tasks (T8.4) run against real PostgreSQL, never a mock of the driver.

## What to test

- Observable behavior and invariants through the public API: construction, normalisation, equality,
  rejected operations, error identity (`error.name`, `instanceof DomainError`), immutability
  (`Object.isFrozen`, rejected assignment), and that a rejected operation leaves state unchanged.
- Every rule boundary: valid value, invalid value, boundary value. Error-catalog tests cover the
  named constructors; extend the existing file instead of creating a parallel one.
- Use cases: exercise them with functional fakes of the ports (plain objects with the interface's
  methods), keeping the real domain. Assert the returned discriminated result, not internal calls.
- Money and allocation: independently computed vectors for payment availability, obligation balance,
  over-allocation rejection, cancellation by inverse movement, and conversion with a frozen
  `ExchangeRate` (DT4); the derived balance from obligations minus notes and allocations (DT5) must
  reconcile exactly. Never use the algorithm under test as its own oracle.
- Persistence (when the task adds it): PostgreSQL real, not emulation, for RLS, constraints,
  concurrency (two payments allocating to the same obligation), rollback, idempotency and replay; the
  application role must not own tables or have `BYPASSRLS`.
- No mocks, no spies, no assertion on private fields, no coverage threshold. Determinism: pass dates
  in the DTO, never read the clock, and make each test independent.
- Temporary state uses a fresh system temp directory or a disposable test database, never committed
  directories or the production database.

## Rules

- Never delete a failing test, weaken an assertion, or skip with `.skip` to get green.
- TDD for complex logic and bug fixes: write the failing case first, then implement.
- Run the affected package, then `pnpm check`, `pnpm lint` and `pnpm format:check` at the root before
  reporting. Report exactly which commands ran and anything unverified.

## Public surface

`tests/public-api.test.mjs` pins the package barrel. When a class, error or type is added to the
public API, extend that test; that is how a contract change becomes visible in review.
