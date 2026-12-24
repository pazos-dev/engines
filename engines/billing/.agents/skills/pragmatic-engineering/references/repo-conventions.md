# Repo conventions (authoritative)

Observed in `engines/billing` and enforced by this skill, together with
`docs/engineering-standard.md` at the repository root and the Billing plan
(`engines/billing/odd/tasks/billing.md`). If a change needs to break one of these, say so explicitly
and get approval first.

## Packages and layers

- One publishable artifact per package: `packages/<name>`. `@pazos-dev/billing-core` is the engine;
  it holds domain **and** application (CQRS), with no transport, ORM or database dependency.
- `@pazos-dev/billing-postgres` is the sibling adapter package that implements the core's ports. The
  core never imports it.
- Dependencies point inward: `domain` knows nothing about `application`; `application` imports
  `domain`; infrastructure (another package) imports `application` + `domain`.
- `@pazos-dev/money` is the only shared kernel allowed. A Billing package never imports another
  engine's package: coordination uses opaque ids and host-provided snapshots.
- Billing modules are separated by responsibility inside the core: `sales`, `purchases`,
  `invoicing`, `fulfillment` and `obligations`. Share only common semantics (money, quantity,
  discounts, taxes, currency); `Sale` and `Purchase` are independent aggregates with their own rules.
- Cross-concept imports go through the concept barrel (`../../domain/article/index.js` style). Inside
  a concept, import the concrete file (`./rules.js`).

## Concept anatomy

```
src/domain/<concept>/
  <concept>.ts        entity class
  rules.ts            <Concept>Rules, static, private constructor
  errors.ts           <Concept>Error with named constructors
  dto.ts              Create<Concept>Dto and friends
  value-objects/*.ts  one concept per file, owns its own validation
  index.ts            barrel: export { Entity }, export type { Dto }
```

`src/application/<concept>/` holds the use cases (`<Concept>Commands` / `<Concept>Queries` or
`<Concept>UseCases`, static methods), `ports.ts` (interfaces) and `index.ts`. Cross-cutting
application helpers live in `src/application/shared/` (`errors/`, `pagination/`, `rules.ts` beside its
concept). Exact folder names inside a module are concretized per slice in the plan; do not invent
another layout.

Shared, domain-neutral mechanisms live in `src/domain/shared/`: `errors/`,
`rules/{text,number,date}.ts`, `value-objects/`. Domain rules never move there just for reuse across
concepts.

## TypeScript shape that the compiler enforces

- ESM `NodeNext`, `strict`, `verbatimModuleSyntax`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`,
  `types: []` in core (`types: ["node"]` in postgres).
- Every relative import ends in `.js`, even from `.ts` sources.
- Type-only imports must use `import type`; mixing value and type in one statement is rejected.
- Optional properties cannot be assigned `undefined` under `exactOptionalPropertyTypes`; widen the
  type or omit the key.
- Indexing an array or record yields `T | undefined`; narrow it, never assert with `!`.

## Exports

- Named exports only. There are no default exports in this repo; do not introduce one.
- Every source folder has an `index.ts` that exports the intended surface, publicly visible types
  included (`export type { CreateArticleDto } from './dto.js'`).
- Never export tests, fixtures or secrets through a barrel.
- Keep the public surface minimal; `tests/public-api.test.mjs` pins it.

## Entity style

- Construction validates: the constructor only assigns, and every assignment goes through a value
  object or a rule. An instance that exists is a valid instance.
- `readonly` public fields plus `Object.freeze(this)` at the end of the constructor. No defensive
  getters when the field is already `readonly`.
- No mutation. Operations that would change state return a new instance or are rejected.
  `private _name` and getters only appear if a genuinely mutable field ever exists.
- Identity is explicit: `equals(other)` compares the identity value object, never the payload.
- Identifiers are opaque strings; never assume UUID or another concrete format.
- Money and exact quantities use `Money` / `Decimal` from `@pazos-dev/money`; never `number` for
  money, rates or exact quantities. Reject overflow and invalid quantities instead of truncating.

## Errors

- One exported error class per concept, extending `DomainError` (domain) or `ApplicationError`
  (application). Cases are named static constructors, so callers need one import per concept:

  ```ts
  export class ArticleError extends DomainError {
    static invalidSku(): ArticleError {
      return new ArticleError('...', 'InvalidArticleSkuError');
    }
  }
  ```

- `error.name` is the stable identifier a host can match on. Do not rename an existing one.
- Concrete per-case classes are the upstream default and are **not** used here; adding some is an
  error-catalog change that needs approval.
- Domain throws; use cases may also return a discriminated result when the outcome is a business
  decision rather than a failure (`ArticleRegistration` with `status: 'created' | 'skuTaken'`).
  Not finding something returns `null`; a malformed identity throws.

## Application style

- Static classes with a private constructor; dependencies are the first parameters, typed by ports
  (`ArticleUseCases.register(articles: ArticleRepository, dto)`). No DI container, no decorators.
- Billing uses CQRS with explicit commands per intent and independent read queries. Commands validate
  idempotency/revision and authorization as the case requires; arbitrary state setters are not
  public commands.
- The use case orchestrates only: it validates by constructing the entity, resolves what the domain
  cannot know, and persists through the port. It never restates a domain rule.
- The authorized multi-company context (`CompanyScope`, actor) is established by the host and
  propagated to the Unit of Work; never trust a free `companyId` from the commercial DTO.
- Ports are plain `interface`s in `ports.ts`, expressed in domain terms (`Invoice`, `InvoiceId`),
  never rows or JSON. A port exists only for a real boundary.
- Pagination uses a stable keyset cursor with deterministic order and limits, per the plan.

## Checks and commands

```bash
pnpm typecheck       # tsc --noEmit per package
pnpm build           # tsc -p tsconfig.build.json, emits dist/
pnpm test            # packages/*/scripts/run-tests.mjs -> node --test tests/**/*.test.mjs
pnpm check           # build + typecheck + test
```

From the repository root, `pnpm check`, `pnpm lint` (oxlint) and `pnpm format:check` (prettier, code
only, Markdown is not formatted) are gates. Type checking plus semantic review is not enough on its
own.

## Language

| Artifact | Language |
| --- | --- |
| Identifiers, public API, exported types | English (`Invoice`, `CreateInvoiceDto`, `InvoiceCommands`) |
| Source comments and doc comments | Spanish, no accents or `ñ` in existing files (keep that ASCII style) |
| README, package docs | Spanish with correct accents |
| Test names, test file names | English, matching `tests/public-api.test.mjs` |
| Commit messages | Conventional Commits, English subject |

The upstream standard asks for Spanish test names. This engine's suite is English, so English wins
here; do not rewrite existing test names.
