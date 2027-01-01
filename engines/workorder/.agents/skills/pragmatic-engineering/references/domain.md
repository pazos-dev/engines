# domain

Entities own behavior and invariants; value objects own their own validation.

## In this repo

- Entity = class in `<concept>/<concept>.ts`. The constructor assigns `readonly` fields through value
  objects and rules, then calls `Object.freeze(this)`. Construction is the validation point.
- Identity is a value object (`WorkOrderId`, `IntakeId`, `ItemId`, `LineId`) and `equals()`
  compares it, never the payload. Identifiers are opaque strings: do not assume UUID or normalise
  them.
- Value objects live in `<concept>/value-objects/*.ts`; they validate in their constructor, expose a
  `readonly value`, implement `equals()` and freeze. Add one when the concept has real equality or a
  reusable invariant, not to wrap a `string` that a single rule already validates.
- `Rules` static classes (`WorkOrderRules`, `LineRules`) hold predicates,
  normalisers and decisions that read as business language, and throw the concept error when they
  fail.
- Immutability over mutation. A state change returns a new instance, or an operation on an immutable
  document validates and rejects. A correction is a new fact or version, never an edit of a
  registered execution, material fact or note. Do not introduce mutable `_fields` and setters without a real
  need, and say so if you do.
- No repositories, no I/O, no clock reads inside rules. Dates arrive in the DTO; the domain never asks
  what time it is.
- Deduce rather than declare when the data already says it.
- Domain services only when behavior belongs to no entity and no value object. Justify one before
  adding it.
- The domain never imports another engine's package. External facts (party, service and material
  references) arrive as opaque ids and host-provided snapshots through application ports.

## Precision and invariants

- Quantities use `Decimal` from `@pazos-dev/money`. Never use `number` for exact magnitudes.
- Line transitions follow the R1 table; the order's technical status is derived from its lines with
  the R1 precedence and is not stored.
- Each line has a revision; service, description, quantity and planned materials change it. Without
  authorization of the current revision a line does not start or complete (R2).
- The sum of a line's executions never exceeds its target and `done` requires reaching it (R4).
- `returned` material never exceeds the pending net consumption (R5).
- An order does not close with items lacking a disposition or with open timers (S20, R1).
- History is append-only: nothing is edited in place or deleted (S23).
- Business identities (execution, material fact, preventive occurrence) are permanent: same id and
  same data repeats the result, different data is a conflict (R4, R6).
- The order number is per company, sequential from 1000 and immutable (S29).
