# domain

Entities own behavior and invariants; value objects own their own validation.

## In this repo

- Entity = class in `<concept>/<concept>.ts`. The constructor assigns `readonly` fields through value
  objects and rules, then calls `Object.freeze(this)`. Construction is the validation point.
- Identity is a value object (`SaleId`, `InvoiceId`, `PurchaseId`) and `equals()` compares it, never
  the payload. Identifiers are opaque strings: do not assume UUID.
- Value objects live in `<concept>/value-objects/*.ts`; they validate in their constructor, expose a
  `readonly value`, implement `equals()` and freeze. Add one when the concept has real equality or a
  reusable invariant, not to wrap a `string` that a single rule already validates.
- `Rules` static classes (`SaleRules`, `InvoiceRules`, `PurchaseRules`) hold predicates, normalisers
  and decisions that read as business language, and throw the concept error when they fail.
- Immutability over mutation. A state change returns a new instance, or an operation on an immutable
  document validates and rejects. Do not introduce mutable `_fields` and setters without a real need,
  and say so if you do.
- No repositories, no I/O, no clock reads inside rules. Dates arrive in the DTO; the domain never asks
  what time it is.
- Deduce rather than declare when the data already says it.
- Domain services only when behavior belongs to no entity and no value object. Justify one before
  adding it.
- The domain never imports another engine's package. External facts (party data, prices, stock,
  warranty) arrive as host-provided snapshots or opaque ids through application ports.

## Precision and invariants

- Money, rates, discounts, taxes and allocations use `Money` / `Decimal` from `@pazos-dev/money`;
  never `number`. Reject overflow, mixed unconverted currencies and invalid quantities instead of
  truncating.
- Discounts, tax breakdowns and instalments must reconcile exactly in minor units; use the kernel
  allocation operations for deterministic splits.
- Preserve quantity precision, reject invalid transitions, and never return or leave a half-valid
  aggregate.
