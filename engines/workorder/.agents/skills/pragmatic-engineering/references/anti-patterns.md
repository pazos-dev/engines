# anti patterns

Reject speculative generality, middle men, god objects, shotgun surgery, primitive obsession,
interface and factory explosions, premature optimisation, over-fragmentation, pattern abuse,
redundant defensive checks and reinventing what already exists.

## Apply per change

Review every new class, interface, file, folder, dependency, abstraction and configuration entry for
one distinct responsibility or one confirmed need. Small related improvements are allowed; an
unauthorised major refactor is not.

Preserve transactions, invariants, concurrency control, idempotency, authorization, precision and
meaningful tests. Do not deduplicate semantically distinct rules just because their code looks alike.

## Local offenders

- **Python-style wrapper layers**: a `Rules` class that only forwards to another rules class. Call
  the shared rule directly.
- **Empty pairs**: a rules file plus a guards file where neither has more than one caller and the
  entity never mutates.
- **Primitive obsession**: a `string` or `number` where an opaque id, exact quantity exists, or
  `number` used for quantities instead of `Decimal` from the `@pazos-dev/money` kernel.
- **Mirrored interfaces**: an interface for a class that has exactly one implementation and no
  boundary.
- **Barrel bypasses**: deep imports into another concept's internals instead of its `index.ts`, or
  duplicate exports that create cycles.
- **Result inflation**: wrapping a genuinely exceptional failure in a union, or throwing for an
  ordinary business decision that the caller must handle.
- **Defensive duplication**: the same validity check in the DTO, the entity and the rule.
- **God order**: one aggregate that absorbs time tracking, appointments, templates and preventive
  plans just because they reference an order.
- **Stored derived state**: persisting the technical status of an order instead of deriving it from
  its lines (R1).
- **Trade-specific fields**: columns or properties for one line of business (phones, vehicles);
  items carry type, label, identifiers and free attributes (S19).
- **Test theatre**: asserting `instanceof` alone, restating the implementation, or adding a case for
  every getter.
- **Spec scaffolding**: a base `Rule`, a registry, a validation engine or a chain of responsibility
  that no requirement asked for.
