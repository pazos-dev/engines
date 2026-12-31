# domain

Entities own behavior and invariants; value objects own their own validation.

## In this repo

- Entity = class in `<concept>/<concept>.ts`. The constructor assigns `readonly` fields through value
  objects and rules, then calls `Object.freeze(this)`. Construction is the validation point.
- Identity is a value object (`CostEntryId`, `CostLayerId`, `CostAdjustmentId`, `CostOfSaleRecordId`)
  and `equals()` compares it, never the payload. Identifiers are opaque strings: do not assume UUID
  or normalise them.
- Value objects live in `<concept>/value-objects/*.ts`; they validate in their constructor, expose a
  `readonly value`, implement `equals()` and freeze. Add one when the concept has real equality or a
  reusable invariant, not to wrap a `string` that a single rule already validates.
- `Rules` static classes (`CostEntryRules`, `CostLayerRules`, `CostAdjustmentRules`) hold predicates,
  normalisers and decisions that read as business language, and throw the concept error when they
  fail.
- Immutability over mutation. A state change returns a new instance, or an operation on an immutable
  document validates and rejects. Do not introduce mutable `_fields` and setters without a real need,
  and say so if you do.
- No repositories, no I/O, no clock reads inside rules. Dates arrive in the DTO; the domain never asks
  what time it is.
- Deduce rather than declare when the data already says it.
- Domain services only when behavior belongs to no entity and no value object. Justify one before
  adding it.
- The domain never imports another engine's package. External facts (purchase costs and components
  from Billing, stock movements from Inventory) arrive as host-provided snapshots or opaque ids
  through application ports.

## Precision and invariants

- Exact quantities and unit costs use `Decimal` from `@pazos-dev/money`; monetary totals use `Money`.
  Never use `number` for exact magnitudes. Reject overflow, non-positive quantities, invalid windows
  and negative balances instead of truncating.
- Cost assigned to outputs, remaining layer/state balances and stock value must reconcile exactly;
  use the kernel's deterministic split operations. Never return or leave a half-valid aggregate.
- Corrections are append-only new events (`CostAdjustment`): never edit a registered cost, and never
  retroactively recompute a closed period without an explicit record.
- Entries and outgoing movements are idempotent by source document/movement reference; replaying the
  same reference never creates a second layer or cost of sale.
- Stock negative and retroactive dates are rejected (DV2); a method configuration snapshot is
  immutable once captured and is not recovered from the current configuration for historical events
  (DV1).
