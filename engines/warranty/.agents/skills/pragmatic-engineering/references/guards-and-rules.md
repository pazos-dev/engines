# Guards, rules, specifications and policies

## Intent

Readable business flows with named, reusable validation semantics. Reduce repeated or distracting
inline conditionals, not the count of `if` tokens at any cost. Preserve fail-fast behavior and every
invariant.

## Choose the abstraction

| Abstraction   | Shape                                                                                          | Use here                                                                   |
| ------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Rule          | Static predicate or normaliser, pure, throws when it validates                                 | Default in this repo: `<Concept>Rules`                                     |
| Decision rule | Static method that returns the resulting value or throws instead of returning a partial result | A quantity/amount adjustment that either succeeds exactly or fails         |
| Guard         | `static x(): void`, throws a typed error, no return value                                      | Only when a precondition is reused across call sites or the entity mutates |
| Value object  | Owns its own invariant and equality                                                            | `PolicyId`, `GrantId`, `Quantity`                                          |
| Specification | Composable predicate object                                                                    | Only when AND/OR/NOT composition is genuinely reused                       |
| Policy        | Encapsulated business decision returning a value                                               | When a decision must be named and swapped (rounding policy, tax treatment) |
| Validator     | Boundary shape check                                                                           | Not in `core`: entity construction is the validator                        |

## How this repo already does it

- Each concept has one `rules.ts` next to the entity, a static class with a private constructor.
- Rules both decide and fail: they throw the concept error instead of returning `false` and letting
  the caller throw later. Rules normalise or throw `GrantError.invalid...()`.
- Predicates that only answer a question are named `isX`/`hasX` and are used by normalisers or by
  use cases.
- Entities are immutable, so there is almost nothing left to guard before mutation. A `Guard` class
  becomes justified only when a genuinely mutable operation appears and several call sites must
  repeat the same precondition.
- Never duplicate a predicate between a rule and a guard, and never add a guard that only forwards to
  one rule.
- Exact quantities and coverage balances belong to value objects/rules using `Decimal` from
  `@pazos-dev/money`; do not reimplement rounding or allocation logic outside the kernel.

## Extraction criteria

- Extract when a business condition repeats, or when a substantial named check obscures the main
  operation.
- Keep a simple one-off `if` or early return local.
- Use the rule directly when only the entity consumes it; the `<Concept>Rules` class exists when
  several call sites or a use case need the same predicate.
- Search the shared rules and value objects first.

## Default error class assumption

Rules throw the concept's error class via named constructors (`ClaimError.invalidState(...)`);
there is one error class per concept, so a new rule case is a named constructor on that class, not a
new class and not a new import for callers.

## File organisation

`grant.ts`, `rules.ts`, `errors.ts`, `dto.ts`, `value-objects/`, `index.ts` inside
`domain/grant/`. Domain-neutral helpers live in `domain/shared/rules/`. No `guards/` folder, no
`rules/` folder, no one-file-per-predicate. `index.ts` stays the only barrel.

## Verification

Test the rule's valid, invalid and boundary values, the typed error it throws (`name` and
`instanceof DomainError`), and that the entity rejects an invalid change without mutating state.
English test names, `node:test`, no mocks. Run `pnpm build` before `pnpm test`.
