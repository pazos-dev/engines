# domain

Entities own behavior and invariants; value objects own their own validation.

## In this repo

- Entity = class in `<concept>/<concept>.ts`. The constructor assigns `readonly` fields through value
  objects and rules, then calls `Object.freeze(this)`. Construction is the validation point.
- Identity is a value object (`PaymentId`, `ReceiptId`, `AllocationId`, `AccountId`) and `equals()`
  compares it, never the payload. Identifiers are opaque strings: do not assume UUID or normalise
  them.
- Value objects live in `<concept>/value-objects/*.ts`; they validate in their constructor, expose a
  `readonly value`, implement `equals()` and freeze. Add one when the concept has real equality or a
  reusable invariant, not to wrap a `string` that a single rule already validates.
- `Rules` static classes (`AccountRules`, `PaymentRules`, `AllocationRules`) hold predicates,
  normalisers and decisions that read as business language, and throw the concept error when they
  fail.
- Immutability over mutation. A state change returns a new instance, or an operation on an immutable
  document validates and rejects. Cancellation is a new inverse movement, never an edit of a
  registered payment or allocation. Do not introduce mutable `_fields` and setters without a real
  need, and say so if you do.
- No repositories, no I/O, no clock reads inside rules. Dates arrive in the DTO; the domain never asks
  what time it is.
- Deduce rather than declare when the data already says it.
- Domain services only when behavior belongs to no entity and no value object. Justify one before
  adding it.
- The domain never imports another engine's package. External facts (obligations, notes and their
  balances from Billing) arrive as opaque ids and host-provided snapshots through application ports.

## Precision and invariants

- Payment, receipt and allocation amounts use `Money` from `@pazos-dev/money`; exchange rates and
  exact conversions use `ExchangeRate`/`Decimal`. Never use `number` for exact magnitudes. Reject
  non-positive amounts, mismatched currencies and negative available balances instead of truncating.
- Sum of allocations of a payment never exceeds its amount; allocations to an obligation never
  exceed its balance. A payment without allocation is an advance whose available amount (amount −
  allocations) can be applied to future obligations of the same counterparty and currency (DT3).
- The exchange rate used to allocate a payment in another currency is frozen on the allocation
  event; never re-convert on read (DT4).
- Reconciliation is manual per movement with an optional statement reference; anulación is an
  inverse movement with reason, never an edit (DT2).
- Correction records are append-only: never edit a registered payment or allocation, and never
  recompute a closed period without an explicit record.
- Idempotency by payment/receipt key: replaying the same key never duplicates a movement or an
  allocation.
- The derived balance is computed from obligations minus notes and allocations, never stored as
  Treasury's own truth (DT5).
