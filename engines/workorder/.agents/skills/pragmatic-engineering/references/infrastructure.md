# infrastructure

Nothing of this layer lives in `packages/core`. Infrastructure is the sibling `packages/postgres`
that depends on the core, never the other way around.

## In this repo

- `@pazos-dev/workorder-postgres` implements the core's port interfaces and translates between domain
  objects and its own technology. Rows, SQL and JSON never cross into the domain.
- Schema is `workorder` with versioned `up`/`down` migrations per `docs/migraciones.md`, advisory lock
  and checksum; no destructive changes or `DROP SCHEMA` in production.
- Every business table has `company_id NOT NULL`, composite keys/unique/FKs scoped by company, and
  checks for quantities and states. No foreign keys between engines.
- RLS is mandatory: `ENABLE` + `FORCE`, read/write policies, company context fixed locally to the
  transaction with `app.company_id`, application role neither owner nor `BYPASSRLS`, deny without a
  valid scope. Workers use minimal explicit policies and never trust a tenant chosen by the client.
- Exact quantities are stored as `NUMERIC`/canonical text validated against `Decimal`; never lose
  precision through `number` or truncate. Instants use `TIMESTAMPTZ`; local calendar dates, if any,
  use `DATE`. The device access secret is stored only encrypted through the host's cipher port (S32).
- Concurrency: every order mutation checks `expectedRevision`; the order number comes from a
  per-company counter locked in the same transaction, unique by `(company_id, number)` (R6); the same
  technician's appointments never overlap, enforced by the database (S27); deterministic lock order;
  constraints as the last barrier. Idempotency follows `docs/idempotencia.md`; outbox/inbox follow
  `docs/outbox-inbox.md`.
- History is append-only and the derived technical status is not stored (S23, R1).
- Unit of Work shares a `PgSession` when the host uses a common database; nested sessions join the
  existing pattern. A reused pool connection must not keep a stale company scope.
- Rehydrate by constructing entities and value objects. That is the only validation route; do not
  bypass it with casts or an `Object.create` shortcut.
- One concrete repository per responsibility; generic repositories only when behavior is genuinely
  shared. A mirrored interface per class is noise.
- The host owns the dependency: the core never opens connections, reads environment configuration or
  manages a pool.
- Mappers are arrow functions when they are one-liners, and only when the representations differ.
- Persist the constraints the domain relies on; a pre-check in a use case does not prevent races.
- Preserve error causes when translating. Do not leak driver error types into the port contract.
- PostgreSQL tests run against a real server (no emulation for RLS or locks).
- Until schema work for a slice exists, do not scaffold tables or migrations speculatively: state
  what you need and ask. T9.1 in particular has no schema, migrations or SQL.
