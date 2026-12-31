# review checklist

## Before editing

- [ ] Read the concept folder, its `rules.ts`, `errors.ts`, the barrel and the tests that cover it.
- [ ] Searched for an existing rule, value object or error to reuse.
- [ ] Requirements and invariants written down; the smallest complete change identified.
- [ ] Approval obtained for a new dependency, public API change, schema change, new folder/package
      or a change to the error catalog.
- [ ] Read the references for the layers being touched (domain, application, infrastructure, testing).
- [ ] Checked the relevant Treasury plan task and specs (`odd/tasks/treasury.md`).

## After editing

- [ ] Responsibilities cohesive; the abstraction is justified and no wrapper was added for its own
      sake.
- [ ] Strict TypeScript respected: no `any`, no `!`, no silencing casts, `import type` used, `.js`
      extensions on relative imports.
- [ ] Named exports only; barrels updated; no cycles; files under 300 lines unless justified.
- [ ] Entity immutability preserved: `readonly` fields, `Object.freeze(this)`, no hidden mutation.
- [ ] Amounts use `Money`, rates/conversions use `ExchangeRate`/`Decimal` from `@pazos-dev/money`,
      never `number`; amounts are positive, allocations never exceed payment availability or
      obligation balance (DT3), and assigned amounts reconcile exactly. Cancellations are inverse
      movements with reason; reconciliation is manual per movement with optional statement reference
      (DT2).
- [ ] Identifiers are opaque; no assumptions about UUID or concrete formats; no imports from another
      engine. Accounts keep their `cash` | `bank` kind and closed payment methods (DT1); no free
      `companyId` in business DTOs.
- [ ] Currency conversion freezes the exchange rate in the event (DT4); payment/receipt key
      idempotency is preserved.
- [ ] Errors use the concept's single class with a named constructor; the existing `name` values are
      untouched; no transport error leaks into the domain.
- [ ] Rules validate before any write; a rejected operation leaves state unchanged.
- [ ] Use cases orchestrate only, and never restate a domain rule or depend on a repository inside
      the domain.
- [ ] Precision, atomicity, concurrency, multi-company isolation, idempotency and authorization
      semantics preserved; outbox/inbox follow the transversal contracts when touched (DT6). The
      derived balance is never stored as Treasury truth (DT5).
- [ ] Tests added or extended as `.test.mjs` with `node:test`, English names, real implementations,
      functional fakes or real PostgreSQL; `tests/public-api.test.mjs` updated for public surface
      changes.
- [ ] `pnpm build` before `pnpm test` (tests read `dist`), then `pnpm check`, `pnpm lint` and
      `pnpm format:check` at the root.
- [ ] Documentation updated when a contract or behavior others rely on changed (`packages/*/README.md`,
      root `README.md`, `AGENTS.md`).
- [ ] Violations fixed or an explicit exception requested.

## Guards and rules review

- [ ] Conditional-heavy flows stay readable; repeated rules are centralised in their owning concept.
- [ ] Rules reuse existing predicates and throw the correct layer error; no duplicated predicate and
  no trivial forwarding chain.
- [ ] Rules stay pure: no mutation, no I/O, no clock, no repository.
- [ ] No rule engine, specification framework or blanket ban on `if`.

## Final response

Brief: what changed, decisions taken, commands run, and anything unverified or knowingly out of
scope.
