# architecture

Adapt to scale and to the conventions already present. Do not impose a full Clean Architecture on a
package that does not need it: this repo already runs one shape, keep it.

## In this repo

- Two layers exist in `packages/core`: `domain` and `application`. A third layer (infrastructure)
  lives in the sibling `packages/postgres` that implements ports.
- Dependencies point inward: `application` may import `domain`; `domain` imports nothing from
  `application` and never a framework, ORM, HTTP client or Node global. The core never depends on
  persistence or frameworks.
- Group by business responsibility module (`settlement` and `shared`) and by business concept inside
  it, not by technical type. Shared mechanisms go to `domain/shared` or `application/shared` only
  when they are domain-neutral.
- Share between accounts, payments/receipts, advances, allocations and reconciliation only objects
  and calculations with exactly the same semantics (opaque ids, money/decimals, dates, company
  scope). Never create a generic `Movement` aggregate or a shared balance hierarchy that forces
  accounting invariants to merge: each concept keeps its own invariants (DT1, DT3).
- An artifact is a package when it is installable on its own (the PostgreSQL adapter). Do not add a
  package for a folder's worth of code.
- No empty folders, no speculative extension points. A port without a consumer is premature.
- Durable coordination (Transactional Outbox, idempotency, Unit of Work) is designed in
  application/infrastructure per DT4/DT6; never let it leak into the domain.

## Ask before

A new layer or folder at package root, a new package, a change in dependency direction, or a change
to a public entry point (`packages/*/src/index.ts`, `package.json` `exports`).
