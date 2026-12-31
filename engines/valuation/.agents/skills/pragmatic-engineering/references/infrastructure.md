# infrastructure

Nothing of this layer lives in `packages/core`. Infrastructure is the sibling `packages/postgres`
that depends on the core, never the other way around.

## In this repo

- `@pazos-dev/valuation-postgres` implements the core's port interfaces and translates between domain
  objects and its own technology. Rows, SQL and JSON never cross into the domain.
- Schema is `valuation` with versioned `up`/`down` migrations per `docs/migraciones.md`, advisory lock
  and checksum; no destructive changes or `DROP SCHEMA` in production.
- Every business table has `company_id NOT NULL`, composite keys/unique/FKs scoped by company, and
  checks for quantities, balances and states. No foreign keys between engines.
- RLS is mandatory: `ENABLE` + `FORCE`, read/write policies, company context fixed locally to the
  transaction with `app.company_id`, application role neither owner nor `BYPASSRLS`, deny without a
  valid scope. Workers use minimal explicit policies and never trust a tenant chosen by the client.
- Exact quantities and unit costs are stored with exact `NUMERIC`/text canonical representations
  validated against `Decimal` from `@pazos-dev/money`; monetary totals as `Money` minor units; never
  lose precision through `number` or truncate. Instants use `TIMESTAMPTZ`; local calendar dates, if
  any, use `DATE`. Method configuration snapshots are immutable versioned copies, never recomputed
  from the current configuration at read time.
- Concurrency: optimistic revision where the plan calls for it; row locks or conditional updates for
  cost layers/state, outgoing cost-of-sale allocation and adjustments; deterministic lock order;
  constraints as the last barrier. Idempotency follows `docs/idempotencia.md`; outbox/inbox follow
  `docs/outbox-inbox.md`.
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
  what you need and ask. T7.1 in particular has no schema, migrations or SQL.
