# review checklist

## Before editing

- [ ] Read the concept folder, its `rules.ts`, `errors.ts`, the barrel and the tests that cover it.
- [ ] Searched for an existing rule, value object or error to reuse.
- [ ] Requirements and invariants written down; the smallest complete change identified.
- [ ] Approval obtained for a new dependency, public API change, schema change, new folder/package
      or a change to the error catalog.
- [ ] Read the references for the layers being touched (domain, application, infrastructure, testing).
- [ ] Checked the relevant Valuation plan task and specs (`odd/tasks/valuation.md`).

## After editing

- [ ] Responsibilities cohesive; the abstraction is justified and no wrapper was added for its own
      sake.
- [ ] Strict TypeScript respected: no `any`, no `!`, no silencing casts, `import type` used, `.js`
      extensions on relative imports.
- [ ] Named exports only; barrels updated; no cycles; files under 300 lines unless justified.
- [ ] Entity immutability preserved: `readonly` fields, `Object.freeze(this)`, no hidden mutation.
- [ ] Exact quantities and unit costs use `Decimal`, totals use `Money` from `@pazos-dev/money`,
      never `number`; quantities are positive, layer/state balances stay non-negative (DV2), and
      assigned costs reconcile exactly. Corrections are append-only with reason and date; closed
      periods reject adjustments (DV4).
- [ ] Identifiers are opaque; no assumptions about UUID or concrete formats; no imports from another
      engine. Weighted average and FIFO keep their own layer/state semantics (DV1); no free
      `companyId` in business DTOs.
- [ ] Method configuration snapshots are immutable and currency conversion freezes the exchange rate
      in the event (DV3); source-document/movement idempotency is preserved.
- [ ] Errors use the concept's single class with a named constructor; the existing `name` values are
      untouched; no transport error leaks into the domain.
- [ ] Rules validate before any write; a rejected operation leaves state unchanged.
- [ ] Use cases orchestrate only, and never restate a domain rule or depend on a repository inside
      the domain.
- [ ] Precision, atomicity, concurrency, multi-company isolation, idempotency and authorization
      semantics preserved; outbox/inbox follow the transversal contracts when touched (DV5).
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
