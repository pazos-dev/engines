---
name: pragmatic-engineering
description: Pragmatic engineering standard for the Warranty engine monorepo. Use when implementing, designing, refactoring or reviewing code under engines/warranty/packages/* so the change follows this repo's layered domain/application style, strict ESM TypeScript, one-error-class-per-concept policy, named-export barrels and node:test suites that read the built dist.
---

# Pragmatic Engineering — warranty edition

Derived from `pazos-dev/pragmatic-engineering` v3.0 and the inventory edition, adapted to Warranty
against `docs/engineering-standard.md` at the repository root and the Warranty plan
(`engines/warranty/odd/tasks/warranty.md`). Where the upstream standard, the inventory edition and
this engine disagree, the repository standard and the Warranty plan win. Every reference file
carries the local case; `references/repo-conventions.md` holds the authoritative map.

## Non-negotiables

1. Inspect before editing: the concept folder you touch, its `rules.ts`, its `errors.ts`, the
   nearest `index.ts` barrel and the tests that already cover it. Search for an existing value
   object or rule before writing a new one.
2. Deliver the smallest complete solution. Preserve existing contracts, invariants, precision and
   immutability. Small related reversible improvements are allowed.
3. Ask before: a new dependency, a public API change, a persisted schema or format change, a folder
   or layer that does not exist yet, or a change of the error catalog.
4. Justify every new class, file, interface and abstraction with one distinct responsibility. This
   engine already refuses speculative layers: match that.
5. Run the affected checks (`pnpm build` before tests, see `references/testing.md`) and report what
   actually ran. Never weaken or delete a failing check.
6. Report briefly: what changed, decisions taken, checks run, anything left unverified.

## Workflow

1. Locate the concept (module `policies`, `assignments`, `grants`, `claims`, `resolutions`,
   `executions`, `coverage`, `evidence` or `shared`, under `domain/<concept>` or
   `application/<concept>`) and read its current code.
2. State requirements and invariants; pick the smallest complete change.
3. Read the references that apply to the layer you are touching — not all of them.
4. Implement: rules validate, value objects own their invariants, entities freeze, ports stay in
   application, infrastructure stays out of the core.
5. Add or extend `.test.mjs` cases with `node:test`; rebuild `dist` so the suite sees the change.
6. Review the diff against `references/review-checklist.md`; fix or request an explicit exception.

## This engine in one table

| Item             | How it works here                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Layout           | `engines/warranty/packages/*` — one publishable artifact per package; `core` has domain + application, `postgres` implements its ports                                                                                                     |
| Modules          | `policies`, `assignments`, `grants`, `claims`, `resolutions`, `executions`, `coverage`, `evidence`; `shared` only for domain-neutral semantics (opaque ids, exact quantities, dates, company scope, pagination, idempotency, outbox/inbox) |
| Concept folder   | `<concept>/<concept>.ts`, `rules.ts`, `errors.ts`, `dto.ts`, `value-objects/*`, `index.ts`                                                                                                                                                 |
| Exact quantities | `Decimal` from `@pazos-dev/money` is the only shared kernel allowed for exact quantities, terms and coverage balances; never `number` for exact quantities or floats                                                                       |
| Mutation         | Entities are immutable: `readonly` fields, assigned once in the constructor, `Object.freeze(this)`                                                                                                                                         |
| Validation       | `Rules` static classes own predicates and normalisation; they throw the concept error                                                                                                                                                      |
| Errors           | One error class per concept with named constructors, extending `DomainError` / `ApplicationError`                                                                                                                                          |
| Exports          | Named exports only; one `index.ts` barrel per source folder; relative imports end in `.js`                                                                                                                                                 |
| Tests            | `packages/*/tests/**/*.test.mjs`, Node test runner, import from `dist/index.js`                                                                                                                                                            |
| Commands         | `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm check` (all three); root gates `pnpm lint` and `pnpm format:check`                                                                                                                      |
| Language         | Identifiers and public API in English; code comments in Spanish (accent-free in existing sources); README/docs in Spanish with accents; test names in English, as the current suite does                                                   |

## References

Read only what the layer you touch needs.

- [repo-conventions](references/repo-conventions.md) — authoritative: layout, exports, errors, commands, language.
- [architecture](references/architecture.md) — when adding a package, folder or layer.
- [domain](references/domain.md) — when adding or changing an entity, value object or rule.
- [application](references/application.md) — when adding a use case, port or result type.
- [infrastructure](references/infrastructure.md) — when adding an adapter package.
- [project-structure](references/project-structure.md) — when deciding where a file goes.
- [coding-style](references/coding-style.md) — when writing any TypeScript here.
- [design-patterns](references/design-patterns.md) — when an abstraction needs justification.
- [error-handling](references/error-handling.md) — when a failure path is added or changed.
- [guards-and-rules](references/guards-and-rules.md) — when validation logic grows or repeats.
- [testing](references/testing.md) — when writing or running tests.
- [anti-patterns](references/anti-patterns.md) — when reviewing for over-engineering.
- [review-checklist](references/review-checklist.md) — before closing any change.
