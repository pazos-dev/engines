# Repo conventions (authoritative)

Observed in `engines/treasury` and enforced by this skill, together with
`docs/engineering-standard.md` at the repository root and the Treasury plan
(`engines/treasury/odd/tasks/treasury.md`). If a change needs to break one of these, say so
explicitly and get approval first.

## Packages and layers

- One publishable artifact per package: `packages/<name>`. `@pazos-dev/treasury-core` is the engine;
  it holds domain **and** application (CQRS), with no transport, ORM or database dependency.
- `@pazos-dev/treasury-postgres` is the sibling adapter package that implements the core's ports.
  The core never imports it.
- Dependencies point inward: `domain` knows nothing about `application`; `application` imports
  `domain`; infrastructure (another package) imports `application` + `domain`.
- `@pazos-dev/money` is the only shared kernel allowed (for money, exchange rates and exact decimals).
  A Treasury package never imports another engine's package: coordination with Billing or
  Contabilidad uses opaque ids and host-provided snapshots.
- Treasury modules are separated by responsibility inside the core: `settlement` and `shared`. Share
  only domain-neutral semantics (opaque ids, money/decimals, dates, company scope, pagination,
  idempotency, outbox/inbox); accounts, payments/receipts, advances, allocations and reconciliation
  are separate concepts and never share an aggregate that forces invariants to merge (DT1, DT3).
- Cross-concept imports go through the concept barrel (`../../domain/settlement/index.js` style).
  Inside a concept, import the concrete file (`./rules.js`).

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
  included (`export type { CreatePaymentDto } from './dto.js'`).
- Never export tests, fixtures or private data through a barrel.
- Keep the public surface minimal; `tests/public-api.test.mjs` pins it.

## Entity style

- Construction validates: the constructor only assigns, and every assignment goes through a value
  object or a rule. An instance that exists is a valid instance.
- `readonly` public fields plus `Object.freeze(this)` at the end of the constructor. No defensive
  getters when the field is already `readonly`.
- No mutation. Operations that would change state return a new instance or are rejected.
  `private _name` and getters only appear if a genuinely mutable field ever exists. Anulación is a
  new inverse movement, never an edit of a registered payment or allocation.
- Identity is explicit: `equals(other)` compares the identity value object, never the payload.
- Identifiers are opaque strings; never normalise them or assume UUID or another concrete format.
- Payment, receipt and allocation amounts use `Money` from `@pazos-dev/money`; exchange rates and
  exact converted amounts use `ExchangeRate`/`Decimal`; never `number` for exact magnitudes. Reject
  over-allocation, non-positive amounts, mismatched currencies and negative available balances
  instead of truncating.
- Domain is pure: no clock reads, I/O or ORM. Instants arrive in inputs; field names and semantics
  follow the Treasury plan (for example the exchange rate frozen on the allocation event per DT4).

## Errors

- One exported error class per concept, extending `DomainError` (domain) or `ApplicationError`
  (application). Cases are named static constructors, so callers need one import per concept:

  ```ts
  export class PaymentError extends DomainError {
    static invalidAmount(): PaymentError {
      return new PaymentError('...', 'InvalidPaymentAmountError');
    }
  }
  ```

- `error.name` is the stable identifier a host can match on. Do not rename an existing one, and use
  the shared idempotency error names from `docs/idempotencia.md` when that contract applies
  (`IDEMPOTENCY_KEY_CONFLICT`, etc.).
- Concrete per-case classes are the upstream default and are **not** used here; adding some is an
  error-catalog change that needs approval.
- Domain throws; use cases may also return a discriminated result when the outcome is a business
  decision rather than a failure. Not finding something returns `null`; a malformed identity
  throws.

## Application style

- Static classes with a private constructor; dependencies are the first parameters, typed by ports
  (`PaymentCommands.register(payments: PaymentRepository, dto)`). No DI container, no decorators.
- Treasury uses CQRS with explicit commands per intent and independent read queries. Commands
  validate idempotency/revision and authorization as the case requires; arbitrary state setters are
  not public commands.
- The use case orchestrates only: it validates by constructing the entity, resolves what the domain
  cannot know, and persists through the port. It never restates a domain rule.
- The authorized multi-company context (`CompanyScope`, actor) is established by the host and
  propagated to the Unit of Work; never trust a free `companyId` from the business DTO or from
  body/query/header input.
- Ports are plain `interface`s in `ports.ts`, expressed in domain terms (`Payment`, `PaymentId`),
  never rows or JSON. A port exists only for a real boundary.
- Pagination uses a stable keyset cursor with deterministic order and limits, per the plan.
- Idempotency and transactional outbox/inbox follow `docs/idempotencia.md` and
  `docs/outbox-inbox.md`: the business effect, its idempotency record and outbox messages live in
  the same transaction; inbox replay never repeats the effect. Outbox events are versioned
  (movement, cancellation, allocation) per DT6.
- `CompanyScope` is authorized by the host and fixed in the adapter/UoW (`docs/multiempresa.md`);
  business DTOs do not carry `companyId`.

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
| Identifiers, public API, exported types | English (`Payment`, `CreatePaymentDto`, `PaymentCommands`) |
| Source comments and doc comments | Spanish, no accents or `ñ` in existing files (keep that ASCII style) |
| README, package docs | Spanish with correct accents |
| Test names, test file names | English, matching `tests/public-api.test.mjs` |
| Commit messages | Conventional Commits, English subject |

The upstream standard asks for Spanish test names. This engine's suite is English, so English wins
here; do not rewrite existing test names.
