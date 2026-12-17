# catalog

Reusable catalog engine.

Pure TypeScript, ESM, strict. No runtime dependencies.

The engine owns the catalog only: prices belong to pricing and billing, and stock
belongs to inventory. Persistence is not part of the engine; it is injected through
ports, one per aggregate.

> **The engine is being rebuilt from the domain up.** Today it holds the attribute,
> the category, the article with its variants, the compatibility statement and the
> service aggregates, with their paginated queries. This file describes what is
> here, not what is planned.

## Model

- `Attribute` describes an article: `id`, `name` and `createsVariant`. With
  `createsVariant: true` every value of that attribute opens a new variant of the
  article — `Color` creates variants, `Marca` does not.
- `Category` groups articles, hangs from a single nullable `parentId` and declares
  the attributes it owns, as `ownAttributeIds`. It inherits its parent's attributes
  automatically: `attributeIds` is the effective list ordered from root to self
  (inherited first, own after), `ownAttributeIds` is what is persisted and `parentId`
  is the parent reference — `null` at a root. Constructed without parent options it is
  a root and behaves as before. A child cannot redeclare an inherited attribute; the
  construction fails with `CATEGORY_INVALID` naming the attribute. Inheritance is
  dynamic on read — reading a category after changing its parent returns the new list
  — while existing `Article` snapshots are untouched: an article keeps the attribute
  list it snapshotted when it was built. `createsVariant` stays global on `Attribute`;
  there are no attribute groups, new entities or variant model changes.
- `Article` belongs to a category and carries the values of the attributes that do
  not create variants. It receives the `Category`, the attribute definitions the
  engine resolved from it and the values `{ attributeId, value }`, and deduces its
  `attributes` from them: exactly one value per fixed declared attribute, in the
  category's order, whatever order the values arrived in. `categoryId` derives
  from `category.id`. A value for an undeclared attribute, a declared attribute
  without a value, a repeated attribute, a variant value among the article values
  and a fixed value inside a variant are rejected. The article snapshots the
  category's attribute list when it is built.
- `Article.type` is derived, never informed: `variable` when the category declares
  at least one attribute with `createsVariant: true`, `simple` otherwise.
- `Article.variants` holds the commercial presentations: an `ArticleVariant` has its
  own `id`, `name`, `sku` and the values of the variant attributes, one per
  attribute and in the category's order. The list is frozen and never empty: with
  no variant attributes the engine builds one base variant. The article has no sku
  of its own; the commercial code lives in each variant, also in the single
  variant of a simple article.
- A variant `sku` cannot be empty and cannot repeat inside the same article. Being
  unique inside the company's catalog is the repository's guarantee: the adapter
  rejects the write with `SkuAlreadyExistsError` when the sku already belongs to
  another article of the same company.
- `Compatibility` states which equipment an article serves. `effect` is
  `"include"` or `"exclude"` and `target` is a list of `{ attributeId, value }`
  pairs that must **all** match, so `[{Marca, Samsung}, {Modelo, A02}]` does not
  cover the Xiaomi A02. An empty `target` means every equipment, which is how
  "serves almost all" becomes a couple of statements instead of a list of two
  hundred. It is not a field of the article: it has its own port, its own use
  cases and its own lifecycle, and an article holds as many statements as
  equipment it wants to cover.
- `Service` is an aggregate of its own, separate from `Article`: it has no article
  commercial variants, no sku, no category attributes or values, no article
  compatibility and no stock (S1). It has an immutable `id` and `name` — the name
  cannot be empty and is not unique in the company's catalog (S2) — and an optional
  `categoryId` that is scope, not a value schema: `null` means the whole catalog,
  and an id means that category and its subtree. A service never inherits nor stores
  the category's attributes (S3).
- `ServiceVariant` is an optional presentation of a service: it has its own `id`,
  `name` and a non-empty `target` of `{ attributeId, value }` pairs that identifies
  the equipment brand or model — `Marca=Samsung`, or `Marca=Samsung` plus
  `Modelo=A02`. Pairs are compared folded (`foldText`), the same attribute cannot
  repeat in a target and two variants of one service cannot repeat the same folded
  target in any order; a service without variants is general. When two variants cover
  the same equipment the one with more pairs wins, and two distinct variants tied on
  specificity fail with `SERVICE_VARIANT_AMBIGUOUS` instead of picking one. Each
  variant has its own identity so pricing can put a price on it (S4). The rule is
  the pure domain function `resolveServiceVariant(service, values)`, which returns
  the winning variant or `null`.
- A service suggests the spares it may need in two combinable ways: `spareCategoryIds`
  names categories whose subtrees supply candidates, and `sparePartIds` names extra
  articles that do not fit those categories. The lists are copied and unique; with
  neither the service carries no spares — an unlock, for example (S6). The catalog
  only stores the ids and categories: expanding subtrees, filtering by the equipment
  model and stock and deducting stock belong to the host and inventory.
- `estimatedTimeMin` is optional on both the service and a variant (`number | null`):
  it is a positive integer when declared and `null` or omitted when there is no
  estimate. A variant without its own time inherits the service's, and if neither
  declares one the effective time is `null`; the engine invents no defaults (S10).

All five are immutable once built: every field is read through a getter and none
has a setter, so an instance already stored in a repository cannot be modified from
the outside. The single mutator in the whole domain is
`Attribute.setCreatesVariant`, because whether an attribute opens variants can
change after it was created. A category, an article, a statement or a service
changes by building another one.

### Company scope

A company is the scope of the engine instance, not of the request. `CompanyId`,
exported from `catalog` (`src/core/domain/shared/companyId.ts`), is an opaque text
value object: it trims surrounding spaces and rejects an empty value with
`InvalidCompanyIdError` (`COMPANY_ID_INVALID`). The catalog defines neither the
company nor its format, and there is no `companies` table nor a foreign key to one:
the identity and format belong to the companies engine or to identity.

The company is delivered once when the engine or the adapter is wired and stays fixed
there. No port, DTO, command input, query input or entity carries a `companyId`: the
five ports (`AttributeRepository`, `CategoryRepository`, `ArticleRepository`,
`CompatibilityRepository`, `ServiceRepository`) did not change, and every read or
write is scoped by the instance that performs it:

```ts
import { Catalog } from "catalog/postgres";
import { InMemoryArticleRepository } from "catalog/in-memory";

const catalog = Catalog.open({ connectionString, companyId: "empresa-1" });
const articles = new InMemoryArticleRepository("empresa-1");
```

- `Catalog.open({ connectionString, companyId })` requires the company (see
  [PostgreSQL](#postgresql)).
- `Catalog.withPool(pool, { catalogName?, companyId, searchPath? })` requires it too;
  the string shorthand `Catalog.withPool(pool, "catalog")` is gone.
- `Catalog.withSession(session, { catalogName?, companyId })` scopes the session to
  that company: a session already scoped to a different one is rejected at mount time
  with `CompanyScopeConflictError` (`COMPANY_SCOPE_CONFLICT`), and a borrowed or
  system session is wrapped in `CompanySession` so `app.company_id` is fixed per
  transaction.
- `Postgres.articles/categories/attributes/compatibilities/services(pool, catalogName, companyId)`
  take the company as a required third argument.
- The in-memory adapters `new InMemory*Repository(companyId)` — the five of them —
  require the company in the constructor: each instance is the view of that company.

`PostgresSession` accepts an optional `companyId`: a session without one is a
system/transport session. `requireCompany()` throws `CompanyScopeError`
(`COMPANY_SCOPE_REQUIRED`) on it, and the PostgreSQL adapters fail closed with that
error before touching the database when they run on a session without scope. The
session fixes `select set_config('app.company_id', $1, true)` at the start of every
transaction — local to the transaction, so it does not stick to the connection that
returns to the pool.

## Usage

```ts
import { Attribute, Category, Article } from "catalog";

const color = new Attribute("a-color", "Color", true);
const marca = new Attribute("a-marca", "Marca");

color.createsVariant; // true
marca.createsVariant; // false
color.setCreatesVariant(false); // the only mutable field

const celulares = new Category("cat-cel", "Celulares", [color.id, marca.id]);
celulares.declaresAttribute("a-color"); // true

const article = new Article({
  id: "p-iphone",
  name: "iPhone 14",
  category: celulares,
  attributes: [color, marca],
  // The values of the fixed attributes stay in the article.
  values: [{ attributeId: marca.id, value: "Apple" }],
  // Every variant carries its own id, name and sku, plus the variant values.
  variants: [
    {
      id: "v-negro",
      name: "iPhone 14 Negro",
      sku: "SKU-NEGRO",
      attributes: [{ attributeId: color.id, value: "Negro" }],
    },
  ],
});

article.categoryId; // "cat-cel"
article.type; // "variable"
article.attributes.map((attribute) => attribute.value); // ["Apple"]
article.variants.map((variant) => variant.sku); // ["SKU-NEGRO"]
```

A service is wired the same way, with its own in-memory repository:

```ts
import { Attribute, Article, Category, ServiceCommands, ServiceQueries } from "catalog";
import {
  InMemoryArticleRepository,
  InMemoryAttributeRepository,
  InMemoryCategoryRepository,
  InMemoryServiceRepository,
} from "catalog/in-memory";

const attributes = new InMemoryAttributeRepository("empresa-1");
const marca = new Attribute("a-marca", "Marca");
const modelo = new Attribute("a-modelo", "Modelo");
await attributes.save(marca);
await attributes.save(modelo);

const categories = new InMemoryCategoryRepository("empresa-1");
const celulares = new Category("cat-cel", "Celulares", [marca.id, modelo.id]);
const repuestos = new Category("cat-rep", "Repuestos", []);
await categories.save(celulares);
await categories.save(repuestos);

const articleRepository = new InMemoryArticleRepository("empresa-1");
await articleRepository.insert(
  new Article({
    id: "p-screen",
    name: "A02 screen",
    category: repuestos,
    attributes: [],
    variants: [
      { id: "v-screen", name: "A02 screen", sku: "SKU-SCREEN-A02", attributes: [] },
    ],
  }),
);

const serviceRepository = new InMemoryServiceRepository("empresa-1");
const serviceCommands = new ServiceCommands(
  serviceRepository,
  categories,
  attributes,
  articleRepository,
);
const serviceQueries = new ServiceQueries(serviceRepository, categories);

await serviceCommands.create({
  id: "s-screen",
  name: "Screen replacement",
  categoryId: celulares.id,
  estimatedTimeMin: 45,
  variants: [
    {
      id: "sv-samsung",
      name: "Samsung screen",
      target: [{ attributeId: marca.id, value: "Samsung" }],
      estimatedTimeMin: 60,
    },
    {
      id: "sv-a02",
      name: "A02 screen",
      target: [
        { attributeId: marca.id, value: "Samsung" },
        { attributeId: modelo.id, value: "A02" },
      ],
      // no estimatedTimeMin: it inherits the service's 45
    },
  ],
  spareCategoryIds: [repuestos.id],
  sparePartIds: ["p-screen"],
});

const offered = await serviceQueries.offeredTo(celulares.id);
offered.items.map((service) => service.id); // ["s-screen"]

const resolution = await serviceQueries.resolveFor("s-screen", [
  { attributeId: marca.id, value: "Samsung" },
  { attributeId: modelo.id, value: "A02" },
]);
resolution.variant?.id; // "sv-a02": the more specific variant wins
resolution.estimatedTimeMin; // 45: the variant declares none, so it inherits the service's
```

## Persistence

A port per aggregate. Every port ships an in-memory implementation under
`catalog/in-memory`. The ports are unchanged: the company is not a parameter — it
travels in the adapter or session that executes the call. An in-memory adapter
receives the company in its constructor and each instance is one company's view;
the PostgreSQL adapters read it from the scoped session that `Catalog` or `Postgres`
builds. A PostgreSQL session without scope fails closed with `CompanyScopeError`
(`COMPANY_SCOPE_REQUIRED`) before touching the database.

- `AttributeRepository` — `findById`, `findAll`, `save`, `remove`.
- `CategoryRepository` — `findById`, `findAll`, `save`, `remove`, `findSubtree`,
  `search`. Categories persist only their own attributes and `parent_id`; the
  effective list is resolved on read with the pure domain rule and never stored
  twice. `findAll` answers every stored category resolved like `findById`, read in
  block with no N+1; `findSubtree` answers the category and all its descendants,
  resolved, in breadth-first order without a fixed depth; an absent id is an empty
  list, not an error. `remove` rejects
  a category with children with `CATEGORY_HAS_CHILDREN`; the in-memory adapter does
  not know about articles because each aggregate has its own port, while PostgreSQL
  keeps rejecting removal with articles through the existing foreign key and message.
- `ArticleRepository` — `findById`, `findByIds`, `stateOf`, `findByVariantSku`,
  `insert`, `update`, `remove`, `search`. Every stored article carries a **revision**: `insert`
  stores it at 1 and `update` writes the next one. `stateOf` answers the article
  plus its revision, for whoever is about to write; `findById` stays for readers,
  and the article query does not need a revision. `update` demands the revision the
  writer read, `expectedRevision`, and refuses before writing in a fixed order: an
  absent id is `ARTICLE_NOT_FOUND`, a revision that is not the stored one is
  `ARTICLE_STALE`, and only then a sku that already belongs to another article is
  `SkuAlreadyExistsError`. A stale snapshot is judged first because that sku may be
  taken precisely by the change the other writer made, so judging the content of an
  old snapshot would confuse (S6). With the revision up to date the sku is judged
  as before, and the skus of the article itself do not count, because an update
  replaces the whole set while they still exist. Every write checks and writes in
  the same tick, before touching a single index, so two concurrent creates of the
  same id cannot both pass. The in-memory adapter keeps a `sku → id` index,
  refreshes it on every write and releases it on remove; a real adapter enforces
  both guarantees with unique indexes. `findByVariantSku` answers which article
  owns a variant sku. `findByIds(ids)` is a single batch read: it answers the
  stored articles with those ids, without repeats and in the requested order,
  leaving absent ids out; an empty list answers empty. `ServiceCommands` uses it to
  validate `sparePartIds` in one read.
- `CompatibilityRepository` — `findById`, `findByArticleId`, `findMatching`,
  `insert`, `remove`, `removeByArticleId`. `insert` rejects a repeated statement
  with `COMPATIBILITY_ALREADY_EXISTS` — the same article and effect over the same
  folded target, in any order — before touching an index, and `remove` rejects an
  absent id with `COMPATIBILITY_NOT_FOUND`. `findMatching` answers which
  statements cover an equipment; it takes no window, because the verdict is a
  domain rule and the window cannot be cut before it is resolved. The in-memory
  adapter keeps an `article → ids` index, a `pair → ids` index, a `signature → id`
  index for the duplicate and the set of empty targets, so no read walks the whole
  catalog.
- `ServiceRepository` — `findById`, `stateOf`, `findAll`, `insert`, `update`,
  `remove`, `search`. Every stored service carries a **revision** of the whole
  aggregate: `stateOf(id)` answers `ServiceState` (`{ service, revision }`) or
  `null`, for whoever is about to write, while `findById` stays for readers.
  `insert` stores a new service in revision 1 and refuses with
  `SERVICE_ALREADY_EXISTS` when the id is already stored, without writing anything.
  `update(service, expectedRevision)` demands the revision the writer read: an
  absent id is `SERVICE_NOT_FOUND`, a stored revision that is not the expected one
  is `SERVICE_STALE`, and with the revision up to date the service is stored in
  `expectedRevision + 1` by compare-and-swap. `remove` is idempotent: removing an
  absent id does not fail. `search` takes a `ServiceFilter` — `text`,
  `categoryIds`, `includeGlobal`, `cursor` and `limit` — and answers the page plus
  the `total` of the whole filter; the order is `(nameFolded, id)`, `nextCursor` is
  `null` on the last page and otherwise an opaque cursor with the position of the
  last delivered row. The in-memory adapter `InMemoryServiceRepository` is exported
  from `catalog/in-memory`.

A port returns promises: a real adapter (SQL, file, HTTP) does not answer on the
spot, so every method is `await`ed.

```ts
import { Attribute } from "catalog";
import { InMemoryAttributeRepository } from "catalog/in-memory";

const attributes = new InMemoryAttributeRepository("empresa-1");
await attributes.save(new Attribute("a-color", "Color", true));

(await attributes.findAll()).map((attribute) => attribute.name); // ["Color"]
await attributes.remove("a-color");
await attributes.findById("a-color"); // null
```

## PostgreSQL

`catalog/postgres` implements the same five ports against PostgreSQL. `Catalog` is the
entry point: it opens the connection and hands back the adapters, so the connection and
the calls live in one place.

```ts
import { Catalog } from "catalog/postgres";

const catalog = Catalog.open({ connectionString, companyId: "empresa-1" });

await catalog.createSchema();

const articles = catalog.articles();
const categories = catalog.categories();
const attributes = catalog.attributes();
const compatibilities = catalog.compatibilities();
const services = catalog.services();

await catalog.close();
```

`Catalog.open` builds a pool whose `search_path` holds the five schemas of the catalog.
`Catalog.withPool(pool, { catalogName?, companyId, searchPath? })` attaches to a pool the
caller builds and does not close it — the string shorthand `Catalog.withPool(pool,
"catalog")` is gone, `companyId` is mandatory. `Catalog.withSession(session, { catalogName?,
companyId })` mounts the catalog on somebody else's session — the inventory engine's, on the
same database — so the catalog's writes land in that session's transaction instead of
opening their own; a session already scoped to another company is rejected with
`CompanyScopeConflictError` (`COMPANY_SCOPE_CONFLICT`), and a borrowed or system session is
wrapped in `CompanySession` so `app.company_id` is fixed in each transaction. `Postgres.articles(pool,
catalogName, companyId)` — with its four siblings, including `Postgres.services(pool,
catalogName, companyId)` — still builds an adapter directly when that is all you need; the
catalog name and the company are both required.

The session is one per catalog and the five adapters share it. It keeps the active client in
`AsyncLocalStorage`, which is why no port needed a new parameter: `query()` runs on the
client of the open transaction, and `transaction(work)` opens one or joins the one already
open in the same async stack — no savepoints, so a nested failure rolls back the whole
transaction, exactly as in the inventory adapter. `catalog.transaction(work)` is the
adapter's unit of work; the engine still does not coordinate aggregates of its own.

Every statement qualifies its table with the catalog's schema — `catalog_articles.articles` —
so nothing is resolved by the connection's `search_path` and two catalogs can share one
session. The names are validated once, when the adapter is built, and every `.sql` in the
package stays unqualified because `createSchema` applies the DDL inside the schema it just
created: the DDL enters the schema, the queries name it. On a borrowed session the catalog
touches nothing: no `search_path`, no schema reset, no pool.

### One session for every engine

`PostgresSession.open` is the whole opening: it creates the pool, fixes the `search_path` and
`close()` ends only that pool. A host — a NestJS backend, for instance — opens it once, hands
the same object to every engine and closes it on shutdown:

```ts
const session = PostgresSession.open({
  connectionString: config.databaseUrl,
  searchPath: catalogSearchPath("catalog", ["inventory", "public"]),
});

const catalog = Catalog.withSession(session, { catalogName: "catalog", companyId: "empresa-1" });

// inside a use case, once for the whole operation
await session.transaction(async () => {
  await catalog.articles().insert(article);
  await inventory.stocks.move(movement); // the inventory adapter, on the same session
});

// onApplicationShutdown
await session.close();
```

Sharing it comes with two rules. The transaction is the host's: it wraps the whole operation,
every engine's write inside it lands on the same client, and there is one commit or one
rollback. And the session can serve more than one catalog because the schema travels inside
each statement instead of living in the connection: `catalogName` only names the set of
schemas (or database) of a test or deployment catalog, it is not the tenant. A company is
one tenant, isolated by `company_id` in the tables, not by a schema of its own. The scoped
session of a catalog is shared with that catalog's adapters, and `Catalog.withSession`
refuses to rescope a session already scoped to another company with
`CompanyScopeConflictError` (`COMPANY_SCOPE_CONFLICT`).

A catalog is **one schema per domain** — `attributes`, `categories`, `articles`,
`compatibilities` and `services` — named `<catalogName>_<domain>`, with `catalog` as
the default name.
Each domain keeps its DDL, its indexes and, when they become necessary, its triggers and
views in its own folder and its own namespace, at the price of no query change: the
adapters use unqualified table names, so only the pool's `search_path` knows the schemas
(see `odd/tasks/esquemas-por-dominio.md`).

### Company scope and row level security

`company_id` is part of the identity and of the isolation, not a filter over a shared
table: all 14 tables of the five domains — `attributes`; `categories` and
`category_attributes`; `articles`, `article_values`, `article_variants` and
`article_variant_values`; `compatibilities` and `compatibility_targets`; `services`,
`service_variants`, `service_variant_targets`, `service_spare_categories` and
`service_spare_parts` — carry `company_id text not null`. Primary keys are composite
`(company_id, id)` and foreign keys are composite over the same row's `company_id`
(`(company_id, <fk>) references <table> (company_id, id)`), so crossing companies is
unrepresentable; nullable `parent_id` and `category_id` use MATCH SIMPLE. Uniques are
per company: `article_variants_sku_key (company_id, sku)`,
`compatibilities_signature_hash_key (company_id, signature_hash)`,
`article_variants_position_key (company_id, article_id, position)` and
`service_variants_position_key (company_id, service_id, position)`. Variant primary keys
are `(company_id, id)`, so a variant id is unique per company. Every index leads with
`company_id` — `articles_name_folded (company_id, name_folded collate "C", id collate "C")`,
`categories_name_folded`, `services_name_folded`, `articles_category`,
`compatibilities_article`, and so on — while the trigram index
`articles_name_folded_trgm` stays over `name_folded`.

Every table enables and forces row level security:

```sql
alter table articles enable row level security;
alter table articles force row level security;
create policy articles_company on articles
  using (company_id = current_company())
  with check (company_id = current_company());
```

`current_company()` is a `stable` SQL function defined in the `attributes` schema, the
first domain created; the other domains resolve it through `search_path` when they create
their policies. It reads `current_setting('app.company_id', true)`. Without
`app.company_id` the comparison is null and fails closed: no row is read and no write
passes. RLS is the net — every adapter statement also filters or writes `company_id`.

`force row level security` binds the table owner too; a superuser still bypasses the
policies, so the application connects with a non-owner role (the RLS suite proves it with
a test role). `createSchema` remains the destructive reset of test catalogs: it drops and
recreates the five schemas with their DDL and RLS. A versioned migration for live schemas
is still pending in `odd/tasks/v2-gaps.md` (T1).

`createSchema` is the whole schema story: **there are no migrations.** It drops the five
schemas if they exist and builds them again from the DDL shipped in the package: the
`.sql` of each domain in `src/postgres/schemas/<domain>/` — `tables.sql`, `indexes.sql` and,
when they are needed, `triggers.sql` and `views.sql` — compiled into one module by
`pnpm generate:sql`, so the published package still carries only JavaScript. The schemas
are created in dependency order, because a schema may only reference schemas that already
exist. That reset is acceptable only on a test database — there is no data to preserve.
Called on a database with real rows, it deletes them. It also needs a pool of its own:
`createSchema()` and `pool` reject on a catalog mounted on somebody else's session, because
that schema is not the catalog's to reset.

Because that reset is irreversible, the name is guarded. `createSchema` accepts only
lower-case identifiers and always refuses `public`, `pg_catalog`, `information_schema`
and every `pg_*` schema. The destructive reset runs only on a name that starts with
`catalog_test_`; any other name needs the explicit option
`{ confirmDestructiveReset: true }`. A rejected name is a `RangeError`: it is the
caller's argument, judged before the database is touched, so nothing in the store failed.
The same validation is exported as `assertSchemaName(name)`, so a caller can reject a name
before putting it in a connection's `search_path`; `assertCatalogName(name)` adds the
bound that keeps the `_compatibilities` suffix inside PostgreSQL's 63-byte identifier.

Before dropping anything, `createSchema` reads the pool's `search_path` and aborts
unless its first five entries are the catalog's schemas, in creation order. The check runs
before the drop, not after: a later check would arrive when the damage is already done. It
reads `search_path` rather than `current_schema()` because the latter is `null` before
the schema exists. When they disagree it throws `PostgresSchemaMismatchError`
(`POSTGRES_SCHEMA_MISMATCH`) and drops nothing. The reset also sets `lock_timeout` and
`statement_timeout` for its transaction, so a schema in use fails instead of holding the
pool.

Because the DDL and every query use unqualified table names, the pool's
`search_path` decides which schemas are used; that is why the reset verifies it. A
write transaction that cannot close cleanly — a failed `commit` or `rollback` —
destroys its connection instead of returning it to the pool with an open or
aborted transaction, and the original error is never replaced by the rollback's.
It throws `PostgresTransactionCloseError` (`POSTGRES_TRANSACTION_CLOSE`) with the
original error as its `cause`. Every rejection the adapter translates carries the
driver error as its `cause`, so the PostgreSQL `code` is never lost.

The schema owns the references between aggregates and every one of them is composite over
the row's `company_id`: `articles.category_id` references `categories (company_id, id)`,
`category_attributes.attribute_id` references `attributes (company_id, id)`,
`category_attributes.category_id` references `categories (company_id, id)`,
`categories.parent_id` references `categories (company_id, id)` and `services.category_id`
references `categories (company_id, id)`, all without cascade. Because the foreign key
reuses the same row's `company_id`, a reference across companies cannot be represented;
nullable `parent_id` and `category_id` use MATCH SIMPLE, so a null is allowed and a
non-null must match a row of the same company. Deleting a category with children is rejected with
`CATEGORY_HAS_CHILDREN`, checked in the same transaction that removes it and
backed by the `parent_id` reference; deleting a category that still has articles or
services keeps the existing foreign-key rejection and message, and deleting an
attribute a category declares is rejected with an error that names it. Lists inside
an aggregate — values, variants, a variant's values, a statement's target, a
service's variants, each variant's target, spare categories and spare parts — belong
to their parent and are deleted with it.

The `services` schema keeps the aggregate in five tables: `services`,
`service_variants`, `service_variant_targets`, `service_spare_categories` and
`service_spare_parts`. `services` holds `company_id`, `id`, `name`, `name_folded`, nullable
`category_id`, nullable `estimated_time_min` and `revision` (`integer not null`);
`service_variants` holds its own
`company_id`, `id`, `service_id`, `position`, `name` and `estimated_time_min`, and each child
list keeps its position. `service_variants.service_id` cascades from the service, and
so do `service_variant_targets` from its variant and both spare lists from the
service; a variant id is part of a composite primary key `(company_id, id)` and unique
per company. Both
`estimated_time_min` columns are `integer` with a check that is `null` or greater
than zero. A variant target stores the raw `value` beside its `value_folded` and the
attribute id, and the child lists keep their declared order in `position`; the
attribute, category and article ids inside those lists are text validated by the
application, with no foreign key. `services_name_folded` indexes `(company_id,
name_folded collate "C", id collate "C")` and `services_category` indexes
`(company_id, category_id)`.
`insert` writes the row in revision 1 and `update` runs the compare-and-swap
(`where company_id = $1 and id = $2 and revision = $3`, setting `revision = revision + 1`), rewriting
every child list inside the same transaction, so a rejection reverts all of it;
`remove` deletes the service and its cascades. A `services_pkey` violation on
`insert` is translated to `SERVICE_ALREADY_EXISTS` with the driver error as
`cause`, and the other foreign-key and unique-constraint rejections become
`PostgresConstraintError` with `cause`. Search filters the
folded name with `strpos`, not `like`, so `%` and `_` are literal, and its keyset
comparison pins `collate "C"` on the parameters, matching the index and the order.

The category hierarchy lives in `categories.parent_id` with its index
`categories_parent` on `(company_id, parent_id)`; `category_attributes` stores only what each
category declares. Ancestor chains, subtrees and effective attributes for a page or
the whole set (`findAll`) are read with recursive CTEs that assume no fixed depth
and resolve the whole set in batch — no per-category read and no N+1. `findSubtree` returns the requested
category first and then each level, ordered by depth and `id`. Category writes run
in a transaction that takes `lock table ... in share row exclusive mode` before
re-reading the ancestor chain and descendants, so concurrent reparentings serialize
and cannot close a cycle while reads keep running; the generated SQL module is
refreshed by `pnpm generate:sql`.

The article revision is a column (see `odd/tasks/actualizacion-optimista.md`) and
the compare-and-swap is a single `update ... where company_id = $1 and id = $2 and
revision = $3`, so
reading the revision and writing it in two steps cannot happen and a concurrent
change cannot be lost. Writes run in a transaction: when the sku check fails after
the compare-and-swap, the rollback reverts the revision too.

Text folding is not delegated to the database. The adapter stores `foldText(name)`
beside the name and filters and orders by that column, so search agrees with the
in-memory adapter exactly and does not depend on `unaccent` or the installation's
dictionary.

`createSchema` installs the `pg_trgm` extension when it is missing, in `public` — which
the reset never drops, so parallel catalogs share it — and the article DDL then creates
the GIN index `articles_name_folded_trgm` over `(name_folded gin_trgm_ops)`. The opclass
is named with the extension's **real** schema, read from `pg_extension.extnamespace`,
instead of unqualified: `pg_trgm` may live in a schema that is not in the connection's
`search_path` — on this machine it lives in another one — and the unqualified
`create index` fails with `42704` there. When the extension is already installed
anywhere, `if not exists` leaves it where it is. The index is speed only: without it the
token search is still correct, and dropping it changes nothing but the plan.

The keyset comparison carries `COLLATE "C"` on its parameters
(`(name_folded, id) > ($1 collate "C", $2 collate "C")`). It is not decoration: without
it the planner stops using `articles_name_folded` as a range and compares every row —
`Index Cond` in `EXPLAIN` against a plain `Filter` — which is the difference the
measurements in `odd/tasks/search-tokens-cursor.md` record between 3,5 ms and 93 ms per
page at a million articles.

Ids are stored and indexed as `text`, not `uuid`, and that is a deliberate
decision with a price: at 100k rows a `uuid` column inserts about 2,8 times cheaper
and its index is roughly 3,5 times smaller (2,2 MB against 7,9 MB). The engine
takes any non-empty id from the caller — the tests use `"p-1"` — so a `uuid` column
would narrow a contract that is not the adapter's to narrow. Revisit it if a
deployment reaches that volume with engine-generated ids only. List order — article values, variants, each variant's values and a
statement's target, a service's variants, each variant's target, spare categories
and spare parts — lives in a `position` column and is read back with `ORDER BY`.

## Application

`CategoryCommands` is the use-case layer for the category aggregate: create,
update and remove. It receives **names**, not ids, and resolves them itself: a
name it already knows is reused, a missing one is created and saved before the
category. Every invariant stays in the domain.

```ts
import { Attribute, CategoryCommands } from "catalog";
import {
  InMemoryAttributeRepository,
  InMemoryCategoryRepository,
} from "catalog/in-memory";

const attributes = new InMemoryAttributeRepository("empresa-1");
await attributes.save(new Attribute("a-marca", "Marca"));
const categories = new CategoryCommands(
  new InMemoryCategoryRepository("empresa-1"),
  attributes,
);

// the id is optional: without it the engine generates one
await categories.create({ name: "Celulares", attributes: ["Marca"] });

// "Color" is created and saved; "Marca" reuses the attribute that exists
await categories.create({
  id: "cat-cel",
  name: "Celulares",
  attributes: ["Marca", "Color"],
});

// the domain is immutable, so an update builds another instance and saves it
await categories.update("cat-cel", { name: "Celulares y tablets" });
await categories.update("cat-cel", { attributes: ["marca", "Modelo"] });

await categories.remove("cat-cel");

// a child inherits its parent's attributes and declares only its own
await categories.create({
  id: "cat-tec",
  name: "Tecnología",
  attributes: ["Marca"],
});
await categories.create({
  id: "cat-cel2",
  name: "Celulares",
  parentId: "cat-tec",
  attributes: ["Modelo"],
});
await categories.update("cat-cel2", { parentId: null });
```

`create` and `update` accept `parentId`: omitted or `null` makes a root on create,
while on update omitted preserves the current parent and `null` makes the category
a root. The parent must exist — a missing one is `CATEGORY_NOT_FOUND` of the parent
— and hanging a category from itself or from a descendant is rejected as a cycle
with `CATEGORY_INVALID`. Changing a parent's attributes or moving a category
validates every descendant, rejecting with `CATEGORY_INVALID` if one redeclares an
attribute it now inherits. `update` without `attributes` preserves `ownAttributeIds`,
not the effective list. `remove` rejects a category with children with
`CATEGORY_HAS_CHILDREN`; in PostgreSQL removal with articles keeps the existing
foreign-key rejection and message. The subtree is read once, nothing is written on
rejection, the in-memory adapter checks and writes in the same tick, and PostgreSQL
repeats the validation inside its hierarchy lock.

Attribute names are matched after trimming and lowercasing, so `" MARCA "`
reuses an existing `Marca`. An omitted field keeps its current value, and an
omitted `attributes` never resolves names: the category keeps the ids it already
declared. Each command reads the attribute port at most once (`findAll()`,
indexed in memory) and checks the category id for collisions only when the
caller supplied it, after the category was built and validated. A missing category throws
`CATEGORY_NOT_FOUND`; creating an
id that already exists throws `CATEGORY_ALREADY_EXISTS` before any attribute is
written; a blank name, a blank id or a blank attribute name fails with the
`CATEGORY_INVALID` or `ATTRIBUTE_INVALID` domain error and nothing is written.
Because the collision check runs after validation, an invalid entry never reaches
the repository and the answer does not reveal whether the id exists.
Validation lives in the domain and runs once, in the `Category` constructor:
the command builds the category first and only then saves the attributes it
created, so a rejection never leaves half-written attributes behind.

`ArticleCommands` is the use-case layer for the article aggregate, with the same
three cases. The category arrives by **id** — its name is neither unique nor
stable — and the values arrive as `{ attribute, value }`, where `attribute` is an
attribute **name**. It never creates attributes: attributes are internal to the
engine, so a name it does not know is `ATTRIBUTE_NOT_FOUND`. Which attributes the
category declares, which value is missing, which attribute repeats and which value
belongs to which side of the article stay a domain rule, rejected with
`ARTICLE_INVALID`.

When nothing is said about variants, the engine builds the base one: a generated
id, the article name, a generated sku and no attributes. Selecting the variants is
the caller's job — the engine never invents combinations — so an article whose
category has variant attributes fails with `ARTICLE_INVALID` unless the variants
arrive. Creating an id that already exists throws `ARTICLE_ALREADY_EXISTS`, a sku
another article already owns throws `SKU_ALREADY_EXISTS`, and neither overwrites
anything. Both collisions are refused by the repository: the article is built and
validated first, and the write is the only place where the company-wide state
exists, so `insert` rejects a taken id and `update` rejects an absent one while it
checks and writes in the same tick — the `await` between the command's own read
and its write is exactly the window that is now closed. `update` still reads the
stored article before writing, because it needs it to keep the omitted fields, and
the adapter demands it again. The article being updated is excluded from the sku
check because its own skus still exist while the update is written.

In `update` a variant is identified by its `id`: an informed variant **with** `id`
is the one already stored, so it keeps its id, its name, its sku and its values
unless the input informs them, and an `id` the article does not have is
`VARIANT_NOT_FOUND` — the caller does not invent identities. A variant informed
**without** `id` is new: the engine generates its id and, if the sku is omitted,
its sku, and its name defaults to the article name. The informed list fixes the
resulting set, so the stored variants left out are removed.

`update` demands the revision the editor read. The editor calls
`stateOf(id)` — the article **and** its revision — shows the form with that
snapshot, and sends `{ expectedRevision }` together with the changes: the adapter
compares it with the stored revision in the same tick that it writes, so two
writers never overwrite each other. A revision that is no longer the stored one
throws `ARTICLE_STALE` and nothing is written; the caller re-reads the state and
shows the new snapshot. The revision belongs to the **whole article**, not to a
field or a variant, so any other change in between — a rename, a variant added,
removed, renamed or moved to another sku — invalidates the snapshot just the same.

A retry of an update that already landed is **not** a conflict: when the adapter
reports `ARTICLE_STALE`, the command re-reads the state and rebuilds the candidate
from that fresh article with the same input — the update is partial, so what the
input omits keeps what is stored — and compares it with the stored article: same
name, same category, the same values in order, and the same variants in order with
their names and values. Equal means that same update is already applied, so it
returns the stored article and writes nothing; different is a real conflict and the
`ARTICLE_STALE` stands. Generated variant identity is never compared: a variant
informed without id or sku gets a new one on every rebuild, which would turn every
retry into a conflict. If the fresh snapshot no longer accepts the input — the
variant it moved is gone — the stale error also stands.

Declared limit (S7): moving a variant from one article to another is **not
atomic**. There is no transfer operation: it is two updates — remove it from one
article, add it to the other — and in between the sku is free, so another writer
can take it. The engine has no unit of work across writes and the revision does not
fix that; a transfer, when needed, goes as an explicit operation with the same
warning.

Creating with an explicit id is **idempotent by content**: a retry of the same
request returns the stored article and writes nothing, while the same id with a
different content keeps failing with `ARTICLE_ALREADY_EXISTS`. "Same request"
compares what the caller informed — name, category, the article values and every
variant's values, per attribute and as a multiset, on the article already resolved
— and never what the engine generated: a variant id or sku counts only when the
input carried one, because the engine generates a new one on every call, so
comparing them would turn every retry into a conflict. Those fields are also not
judged as loose sets: each informed variant is paired, by its resolved values,
with the stored variant that carries them, and the informed id, sku and name are
demanded on that same stored variant, so crossing them between two variants of the
article is still a conflict. One stored variant satisfies at most one informed
variant, and the ones carrying more identity pick first. The predicate lives in
`articleIdempotency.ts`, next to the command, because judging a retry needs the
caller's input as well as the stored and the freshly built article; the command
copies what the caller informed — the article values and every variant's values,
not just the variant identity — before its first `await`, so a caller mutating its
own input while the command waits cannot turn a real conflict into a retry.
Declared limit:
two **simultaneous** identical creates are not idempotent
between them — one wins and the other gets `ARTICLE_ALREADY_EXISTS`; idempotency
covers retries, and `insert` still gives the hard guarantee. Without an id nothing
is a retry: every call is a new article.

```ts
import { Attribute, Category, ArticleCommands } from "catalog";
import type { UpdateArticleInput } from "catalog";
import {
  InMemoryAttributeRepository,
  InMemoryCategoryRepository,
  InMemoryArticleRepository,
  InMemoryCompatibilityRepository,
} from "catalog/in-memory";

const attributes = new InMemoryAttributeRepository("empresa-1");
await attributes.save(new Attribute("a-marca", "Marca"));
await attributes.save(new Attribute("a-talle", "Talle", true));
const categories = new InMemoryCategoryRepository("empresa-1");
await categories.save(new Category("cat-cel", "Celulares", ["a-marca"]));
await categories.save(new Category("cat-ropa", "Ropa", ["a-marca", "a-talle"]));
const articleRepository = new InMemoryArticleRepository("empresa-1");
const compatibilities = new InMemoryCompatibilityRepository("empresa-1");
const articles = new ArticleCommands(articleRepository, categories, attributes, compatibilities);

/**
 * What an editor does: read the state — the article and its revision — and then
 * demand that revision, so a snapshot from before someone else's change is
 * rejected with `ARTICLE_STALE` instead of overwriting it.
 */
const edit = async (id: string, input: UpdateArticleInput) => {
  const state = await articleRepository.stateOf(id);

  if (state === null) {
    throw new Error(`no existe el artículo ${id}`);
  }

  return articles.update(id, input, { expectedRevision: state.revision });
};

// the id is optional: without it the engine generates one
await articles.create({
  id: "p-1",
  name: "iPhone 14",
  categoryId: "cat-cel",
  values: [{ attribute: " marca ", value: "Apple" }],
});

// the same create again is a retry of the same request: it returns the stored
// article and writes nothing, even with the values in another order
await articles.create({
  id: "p-1",
  name: "iPhone 14",
  categoryId: "cat-cel",
  values: [{ attribute: "Marca", value: "Apple" }],
});

// the name changes; values and category are kept
await edit("p-1", { name: "iPhone 15" });

// `values` replaces the whole set and `categoryId` moves the article, and the
// domain validates both against the attributes the new category declares
await edit("p-1", {
  categoryId: "cat-cel",
  values: [{ attribute: "Marca", value: "Samsung" }],
});

// variants arrive by attribute name too; in create their ids, names and skus are
// optional and the engine fills in what is missing
await articles.create({
  id: "p-2",
  name: "Remera",
  categoryId: "cat-ropa",
  values: [{ attribute: "Marca", value: "Nike" }],
  variants: [
    { id: "v-m", sku: "SKU-M", values: [{ attribute: "Talle", value: "M" }] },
    { id: "v-l", sku: "SKU-L", values: [{ attribute: "Talle", value: "L" }] },
  ],
});

// an informed `id` is the variant that already exists: it is moved, not deleted
// and created again, so it keeps its sku and name; the stored variants left out
// of the list are removed, and an unknown id is `VARIANT_NOT_FOUND`
await edit("p-2", {
  variants: [{ id: "v-m", values: [{ attribute: "Talle", value: "XL" }] }],
});

await articles.remove("p-1");
```

The whole entry is copied before the first `await`, so a caller cannot change it
mid-flight. `undefined` means omitted and keeps the current value; `null` is not
an omission and fails with `ARTICLE_INVALID`. Names are matched after trimming and
lowercasing, with the same rule as the category, and the attribute port is read at
most once per command (`findAll()`, indexed in memory): one read resolves both the
definitions the category declares and the names of the article and variant values,
and it is skipped only when there is nothing to resolve. A missing category is
`CATEGORY_NOT_FOUND` and a missing article `ARTICLE_NOT_FOUND`; an omitted
`variants` keeps the current set, ids and skus included. Everything is resolved in
memory and the `Article` is built — the single validation — before anything is
written.

`ServiceCommands` is the use-case layer for the service aggregate — create, update
and remove — and receives `(serviceRepository, categoryRepository,
attributeRepository, articleRepository)`. `create` takes an optional `id`; without
it the engine generates one and always inserts. With an explicit `id`, a create is
idempotent by content: a retry of the same request — same name, category, estimated
time, variants by target/name/time and the variant ids the caller informed, and
spares in the same order — returns the stored service and writes nothing, while
the same id with a different content fails with `ServiceAlreadyExistsError`
(`SERVICE_ALREADY_EXISTS`) before writing. The comparison does not demand generated
variant ids the caller did not inform. `update(id, input, { expectedRevision })`
demands the revision the editor read; it keeps every omitted field and treats
`null` as a value that clears `categoryId` or `estimatedTimeMin`; an informed
`variants`, `spareCategoryIds` or `sparePartIds` replaces the whole list, and an
empty list clears it. A variant informed without `id` gets a generated one on each
call; an informed `id` is used as given. A stored revision that is not the expected
one is not always a conflict: if the candidate rebuilt from the fresh snapshot
equals the stored service, the same update already landed, so the command returns
the stored service and writes nothing; otherwise it throws `ServiceStaleError`
(`SERVICE_STALE`). `remove(id)` is `SERVICE_NOT_FOUND` when the id does not exist,
and otherwise deletes it.

Every reference is validated against the catalog with at most one read per port:
when the service has no `spareCategoryIds`, a non-null target category is checked
with a single `categoryRepository.findById` (and if there is no target category and
no spare category, categories are not read at all); when there are
`spareCategoryIds`, a single `categoryRepository.findAll()` validates them together
with the target category when it is not `null`. The target attributes of every
variant share one `attributeRepository.findAll()` (skipped when the service has no
variants), and `sparePartIds` uses one `articleRepository.findByIds` call (skipped
when empty). A missing category is `CATEGORY_NOT_FOUND`, a missing target attribute
is `ATTRIBUTE_NOT_FOUND` and a missing extra article is `ARTICLE_NOT_FOUND`. The
aggregate is built — the single domain validation — before the commands write
anything, and the input is copied before the first `await`, so a rejection leaves
nothing half-written and a caller cannot mutate the request mid-flight. Like an
article, a service carries an aggregate-wide revision: `update` compares the
expected revision and writes in the same tick, so a concurrent writer cannot be
lost. The read side lives in `ServiceQueries` (`search`, `offeredTo`, `resolveFor`,
described under Queries).

```ts
import { ServiceCommands } from "catalog";
import {
  InMemoryArticleRepository,
  InMemoryAttributeRepository,
  InMemoryCategoryRepository,
  InMemoryServiceRepository,
} from "catalog/in-memory";

const serviceRepository = new InMemoryServiceRepository("empresa-1");
const serviceCommands = new ServiceCommands(
  serviceRepository,
  new InMemoryCategoryRepository("empresa-1"),
  new InMemoryAttributeRepository("empresa-1"),
  new InMemoryArticleRepository("empresa-1"),
);

await serviceCommands.create({ id: "s-screen", name: "Screen replacement" });

// the editor reads the state — the service and its revision — and demands it
const state = await serviceRepository.stateOf("s-screen");
if (state !== null) {
  await serviceCommands.update(
    "s-screen",
    { estimatedTimeMin: 45 },
    { expectedRevision: state.revision },
  );
}

await serviceCommands.remove("s-screen");
```

### Contract with other engines

- **Pricing and billing** own the money. The catalog stores no price, base or per
  variant, and no currency (S5). Pricing references `Service.id` for the base price
  and a `ServiceVariant.id` for the brand/model price; the catalog defines the
  variants and the estimated time, and pricing puts the price on them.
- **Work orders** (a separate engine) reference `Service.id` and `ServiceVariant.id`
  as opaque ids and copy a snapshot — name, variant, price, time and spares — when
  they create the order line, so a later catalog change does not rewrite a live
  order (S8). The catalog knows neither the order lifecycle nor which spares are
  used, and it never deducts stock.
- **Inventory** owns stock. The catalog only knows the articles and ids that can be
  suggested as spares; it has no price and no stock of its own.
- **The host** resolves `offeredTo` with the equipment's category, expands
  `spareCategoryIds` to their subtrees and adds `sparePartIds`, filters the
  candidates with `CompatibilityQueries` for the equipment model and with inventory
  for stock, and coordinates the stock deduction when the service is applied. The
  catalog does not expand `spareCategoryIds`, know the order's model or deduct
  stock.

## Queries

`CategoryQueries` is the read side of the category aggregate: two operations,
`search` and `hierarchy`, and no mutation at all. It receives the
`CategoryRepository` and returns `Category` entities, without a DTO or a mapper,
and it never resolves nor creates attributes. `search` accepts `parentId` alongside
`text`: omitted means all categories, `null` roots and an id direct children,
combined with text and pagination. An unknown `parentId` returns an empty window
with total 0.

```ts
import { CategoryQueries } from "catalog";
import { InMemoryCategoryRepository } from "catalog/in-memory";

const categories = new CategoryQueries(new InMemoryCategoryRepository("empresa-1"));

const page = await categories.search({ text: "celu" });
page.items; // the matching categories, ordered by name, ignoring case and accents
page.total; // every category of the same filter, not the returned window
page.offset; // 0
page.limit; // 20

await categories.search({ text: "celu", page: { offset: 20, limit: 10 } });
await categories.search({ parentId: null }); // only root categories

const forest = await categories.hierarchy();
forest; // [{ category, children: [...] }]: every root with its descendants nested

const subtree = await categories.hierarchy({ rootId: "cat-cel" });
subtree; // a single root node for that category with its descendants, or []
```

`limit` defaults to 20 and is valid from 1 to 100; `offset` defaults to 0 and
cannot be negative. Both must be integers: anything else fails with
`PAGE_INVALID` and nothing is clamped. A page past the total returns empty `items`
and leaves `total` untouched, which is not an error. The filter and the window
travel to the port, so a real adapter resolves them instead of the application
reading everything. `foldText` (lowercase, no accents) is the single folding rule
behind the text filter and the ordering, and ties break by `id` so pages are
stable.

`hierarchy` returns the nested hierarchy as a forest of `{ category, children }`
nodes: `category` is the resolved `Category` (effective list, own list and
`parentId`), children nest arbitrarily deep, and roots and siblings are ordered by
folded name with the same `id` tiebreak as `search`. Without `rootId` it reads every
category once through `findAll` and returns all roots with their descendants; with
`rootId` it reuses `findSubtree` and returns that category as the single root of
its subtree, while an unknown `rootId` returns `[]`. The tree is assembled by the
pure domain rule `buildCategoryTree`, and nothing is mutated.

`ArticleQueries` is the read side of the article aggregate over the article
port: one `search`, `Article` entities, no DTO, and no read of the attribute port.
It reports the filtered total and the catalog total separately. It also receives
the category port — a constructor contract change (S12) — to resolve a category
subtree once per search when `categoryId` is present, and the compatibility port,
because the caller asked for a single answer with the article and what it serves:
the alternative is one read per article, which is exactly the cost the spec avoids.

```ts
import { ArticleQueries } from "catalog";
import {
  InMemoryArticleRepository,
  InMemoryCategoryRepository,
  InMemoryCompatibilityRepository,
} from "catalog/in-memory";

const articles = new ArticleQueries(
  new InMemoryArticleRepository("empresa-1"),
  new InMemoryCompatibilityRepository("empresa-1"),
  new InMemoryCategoryRepository("empresa-1"),
);

const page = await articles.search({ text: "iphone", page: { limit: 10 } });
page.items; // [{ article }], ordered by name, ignoring case and accents
page.total; // every article of the same filter
page.catalogTotal; // every article of the catalog, filter aside

// with the optional request the item also carries what the article states
const withCompatibilities = await articles.search({
  text: "iphone",
  compatibilities: { values: [{ attributeId: "a-marca", value: "Samsung" }] },
});
withCompatibilities.items;
// [{ article, compatibilities: { verdict: "included" | "excluded", statements } }]

// the category filter includes the category and its whole subtree, resolved once
const subtree = await articles.search({ categoryId: "cat-cel", text: "iphone" });
subtree.total; // every article of the subtree matching the text
```

Without the request the item is `{ article }` and the compatibility port is not
read at all. With it, the equipment is resolved **before** any read — a repeated
attribute fails with `COMPATIBILITY_INVALID` and nothing is read — and then one
`findMatching` covers the whole page: statements are grouped by article and the
verdict is resolved per article with the same rule as the compatibility query.
Only the statements that cover the requested equipment come back, not every
statement of the article: the rest say nothing about the device the caller is
looking at. An article that states nothing about that equipment carries no
`compatibilities` field, because not stating something is not the same as stating
that it does not fit.

`search` also accepts `categoryId`: it returns articles whose category is that one
or any descendant, combinable with `text`, cursor and counts. The subtree is
resolved once through `CategoryRepository.findSubtree(categoryId)` and the article
port receives `categoryIds` membership, so adapters never know the hierarchy and
there is no N+1. An unknown `categoryId` returns an empty window with total 0.
`catalogTotal` stays the whole-catalog count, filter aside.

> The item shape is a package contract change: `items` used to be
> `readonly Article[]` and is now `readonly { article, compatibilities? }[]`.

### Tokens, cursor and counts

The text of a search is folded with `foldText` and split by spaces: the empties are
dropped, the repeats are dropped and the order is kept, up to eight tokens — the rest
is ignored. A blank text is a search without text, not an empty token.

An article enters when **any** of those tokens appears as a substring of the folded
name (`name_folded LIKE '%' || token || '%'`), so a single token behaves exactly as it
always did: a substring of the name, not anchored. With tokens the page is ordered by
`match_score DESC, name_folded COLLATE "C", id COLLATE "C"`, where `match_score` is how
many tokens appear in the name; without tokens the order is the plain
`name_folded COLLATE "C", id COLLATE "C"`. Ranking by matches is the honest cost of
this search: with a token that matches one article in ten, the database has to read
every match to order the page, and no index avoids it. The caller who asks for tokens
accepts that (S3, L8).

```ts
const first = await articles.search({ text: "dis a15", page: { limit: 20 } });
first.items; // the best matches first: "Disco A15", then "Disco A02" and "Funda A15"
first.hasMore; // true
first.nextCursor; // an opaque string; the caller never builds it

const second = await articles.search({
  text: "dis a15",
  page: { limit: 20, cursor: first.nextCursor ?? undefined },
});
second.nextCursor; // null on the last page
```

The cursor is keyset, not a displacement: the engine reads `limit + 1` rows, and the
extra one is what makes `hasMore` true and `nextCursor` the position of the last row it
delivered. `nextCursor` is `null` on the last page, so it is also the answer to "is
there more". A cursor carries `(nameFolded, id)` without tokens and
`(matchScore, nameFolded, id)` with them, so a cursor from the other kind of search — or
one that cannot be decoded — is rejected with `CURSOR_INVALID` instead of silently
skipping rows. `page.offset` is still there for the callers that use it, and it costs
O(offset) over the index; it cannot travel with a cursor, because the cursor _is_ the
position, so a non-zero offset beside it fails with `PAGE_INVALID`.

Counting is opt-in, because it is the most expensive part of a page: it is one full
pass over the relation (66–180 ms at a million articles) while the window itself uses
the index. `counts: "none"` is the default and the two keys do not travel at all; the
type declares them optional, so a caller that wants the number asks for it with
`counts: "exact"` and gets exactly the contract it had before.

```ts
const plain = await articles.search({ text: "dis" });
plain.items; // the window, unaffected
plain.total; // undefined: nobody asked to count

const counted = await articles.search({ text: "dis", counts: "exact" });
counted.total; // the pass happened, once
counted.catalogTotal;
```

Counting is cached by default. `ArticleQueries` builds an
`InMemoryArticleSearchCountCache` with `DEFAULT_COUNT_TTL_SECONDS` (30 s) when the
caller does not pass the fourth argument (after the three repositories); passing
`null` disables it, and passing `{ cache, ttlSeconds }` replaces it with any other
implementation of the port (`catalog/in-memory` re-exports the same class, with an
injectable clock).

```ts
import { InMemoryArticleSearchCountCache } from "catalog/in-memory";

const fresh = new ArticleQueries(
  articleRepository,
  compatibilityRepository,
  categoryRepository,
  null,
);
const shared = new ArticleQueries(
  articleRepository,
  compatibilityRepository,
  categoryRepository,
  {
    cache: new InMemoryArticleSearchCountCache(),
    ttlSeconds: 60,
  },
);
```

The key is the token list sorted alphabetically, because the score does not depend on
the order in which the tokens arrived: `"dis a15"` and `"a15 dis"` share an entry.
When a category filter is present the key also carries the requested `categoryId`,
because two subtrees with the same text have different totals and cannot share an
entry. **There is no invalidation on write.** A new article does not refresh the number until
the TTL expires, which is the price of counting once instead of once per page; a page
served from the cache asks the adapter for no counts at all.

### Service queries

`ServiceQueries` is the read side of the service aggregate and receives
`(serviceRepository, categoryRepository)`. It returns `Service` entities, without a
DTO, and has three operations and no mutation: `search`, `offeredTo` and
`resolveFor`.

```ts
import { ServiceQueries } from "catalog";
import {
  InMemoryCategoryRepository,
  InMemoryServiceRepository,
} from "catalog/in-memory";

const queries = new ServiceQueries(
  new InMemoryServiceRepository("empresa-1"),
  new InMemoryCategoryRepository("empresa-1"),
);

const page = await queries.search({ text: "screen", limit: 20 });
page.items; // services whose folded name contains "screen"
page.total; // every service of the same filter, not just the window
page.nextCursor; // an opaque cursor, or null on the last page

const offered = await queries.offeredTo("cat-cel", { limit: 10 });
offered.items; // services offered to that category, its ancestors or the whole catalog

const resolution = await queries.resolveFor("s-screen", [
  { attributeId: "a-marca", value: "Samsung" },
  { attributeId: "a-modelo", value: "A02" },
]);
resolution.service.id; // "s-screen"
resolution.variant; // the winning ServiceVariant, or null for a general service
resolution.estimatedTimeMin; // the variant's own time, else the service's, else null
```

`search` filters by text folded with `foldText` as a substring of the folded name —
not by tokens — and paginates by keyset cursor over `(nameFolded, id)`: the order is
the folded name and the id breaks ties, so pages are stable and a cursor from another
search cannot silently skip rows. `limit` defaults to 20 and is valid from 1 to 100;
anything else fails with `PAGE_INVALID`. A cursor that cannot be decoded is rejected
with `CURSOR_INVALID` before the port is read. `total` is the count of the whole
filter, not the returned window, and `nextCursor` is `null` on the last page.

`offeredTo(categoryId, { cursor?, limit? })` reads the categories once with `findAll`
and validates that the category exists; a missing one is `CATEGORY_NOT_FOUND`. It
answers the services whose `categoryId` is the requested category, one of its
ancestors, or `null` (the whole catalog), with the same cursor and limit rules as
`search`. It does not expand the requested category's descendants: a service offered
only to a child category is not returned when asking for the parent.

`resolveFor(serviceId, values)` reads the service (`SERVICE_NOT_FOUND` when absent),
resolves the winning variant with the pure rule `resolveServiceVariant` and returns
`{ service, variant, estimatedTimeMin }`, where `variant` is the winner or `null`
for a general service and `estimatedTimeMin` is the effective time —
`variant.estimatedTimeMin ?? service.estimatedTimeMin ?? null`. Two distinct
variants tied on specificity throw `SERVICE_VARIANT_AMBIGUOUS`.

## Compatibility

`CompatibilityCommands` declares and removes statements, one at a time: there is
no set to replace. The statement is built and validated before the first `await`,
then the article must exist (`ARTICLE_NOT_FOUND`) and every attribute of the target
must exist (`ATTRIBUTE_NOT_FOUND`, read once with `findAll()` and skipped when the
target is empty). The value itself is free text and is not checked against the
catalog: only the attribute is. `remove` hands the id to the adapter, which is the
authority on whether it exists, so there is no window between looking and deleting.
`removeForArticle` deletes every statement of an article; `ArticleCommands.remove`
already calls it, so deleting an article takes its statements with it.

`CompatibilityQueries.search` answers the counter question — what serves this
equipment — with the verdict already resolved.

```ts
import { CompatibilityCommands, CompatibilityQueries } from "catalog";
import {
  InMemoryArticleRepository,
  InMemoryAttributeRepository,
  InMemoryCompatibilityRepository,
} from "catalog/in-memory";

const compatibilities = new InMemoryCompatibilityRepository("empresa-1");
const commands = new CompatibilityCommands(
  compatibilities,
  articles,
  attributes,
);
const queries = new CompatibilityQueries(compatibilities, articles);

// a screen that fits the Samsung A02 only
await commands.declare({
  articleId: "p-1",
  effect: "include",
  target: [
    { attributeId: "a-marca", value: "Samsung" },
    { attributeId: "a-modelo", value: "A02" },
  ],
});

// a charging connector that serves everything but that pair
await commands.declare({ articleId: "p-2", effect: "include", target: [] });
await commands.declare({
  articleId: "p-2",
  effect: "exclude",
  target: [
    { attributeId: "a-marca", value: "Samsung" },
    { attributeId: "a-modelo", value: "A02" },
  ],
});

const page = await queries.search({
  values: [
    { attributeId: "a-marca", value: "Samsung" },
    { attributeId: "a-modelo", value: "A02" },
  ],
});
page.items; // [{ article, verdict: "included" | "excluded" }]
page.total; // how many articles state something about this equipment
```

The verdict goes to the statement that requires more pairs, because a longer
target is more precise; on a tie `exclude` wins, so the result does not depend on
the order the statements were declared. Values are compared folded and trimmed
(`foldText`), so casing, accents and a stray space never create an incompatibility.
An article that declared nothing does not appear: not stating something is not the
same as stating that it does not fit. `limit` defaults to 20 and is valid from 1 to
100, `offset` cannot be negative, and anything else fails with `PAGE_INVALID`. The
window is cut in the application and the order is by article id — the only stable
order that does not read every candidate; `ofArticle` returns the statements an
article declared, without a verdict.

## Errors

A rejection the engine can explain is a `DomainError` or an `ApplicationError`
subclass with a stable `code`, and the message says what is wrong in Spanish.

| Error                                 | `code`                         | Layer       |
| ------------------------------------- | ------------------------------ | ----------- |
| `InvalidAttributeError`               | `ATTRIBUTE_INVALID`            | domain      |
| `InvalidCategoryError`                | `CATEGORY_INVALID`             | domain      |
| `CategoryHasChildrenError`            | `CATEGORY_HAS_CHILDREN`        | domain      |
| `InvalidCompanyIdError`               | `COMPANY_ID_INVALID`           | domain      |
| `InvalidArticleError`                 | `ARTICLE_INVALID`              | domain      |
| `InvalidServiceError`                 | `SERVICE_INVALID`              | domain      |
| `ServiceVariantAmbiguousError`        | `SERVICE_VARIANT_AMBIGUOUS`    | domain      |
| `CategoryNotFoundError`               | `CATEGORY_NOT_FOUND`           | application |
| `CategoryAlreadyExistsError`          | `CATEGORY_ALREADY_EXISTS`      | application |
| `ArticleNotFoundError`                | `ARTICLE_NOT_FOUND`            | application |
| `ArticleAlreadyExistsError`           | `ARTICLE_ALREADY_EXISTS`       | application |
| `ArticleStaleError`                   | `ARTICLE_STALE`                | application |
| `ServiceNotFoundError`                | `SERVICE_NOT_FOUND`            | application |
| `ServiceAlreadyExistsError`           | `SERVICE_ALREADY_EXISTS`       | application |
| `ServiceStaleError`                   | `SERVICE_STALE`                | application |
| `CompanyScopeError`                   | `COMPANY_SCOPE_REQUIRED`       | application |
| `CompanyScopeConflictError`           | `COMPANY_SCOPE_CONFLICT`       | application |
| `AttributeNotFoundError`              | `ATTRIBUTE_NOT_FOUND`          | application |
| `VariantNotFoundError`                | `VARIANT_NOT_FOUND`            | application |
| `SkuAlreadyExistsError`               | `SKU_ALREADY_EXISTS`           | domain      |
| `InvalidPageError`                    | `PAGE_INVALID`                 | application |
| `InvalidCursorError`                  | `CURSOR_INVALID`               | application |
| `InvalidCompatibilityError`           | `COMPATIBILITY_INVALID`        | domain      |
| `CompatibilityNotFoundError`          | `COMPATIBILITY_NOT_FOUND`      | application |
| `CompatibilityAlreadyExistsError`     | `COMPATIBILITY_ALREADY_EXISTS` | application |
| `CompatibilityAttributeNotFoundError` | `ATTRIBUTE_NOT_FOUND`          | application |

`CATEGORY_INVALID` also covers the hierarchy reasons: a blank parent id,
redeclaring an inherited attribute (the reason names the attribute) and hanging a
category from itself or from a descendant (a cycle).

`SERVICE_INVALID` also covers the service domain guards: a blank id or name, a
blank category id, a non-integer or non-positive estimated time, a malformed target,
an empty variant target, a repeated attribute in a target, two variants of one
service with the same folded target in any order, and a blank entry in a spare id
list (repeated ids are deduplicated keeping their first occurrence).
`SERVICE_STALE` covers an update whose expected revision is no longer the stored
one and whose candidate differs from what is stored; when the candidate matches,
the command treats it as a retry and returns the stored service.
`ServiceCommands` and `ServiceQueries` reuse the existing
`CategoryNotFoundError` (`CATEGORY_NOT_FOUND`), `AttributeNotFoundError`
(`ATTRIBUTE_NOT_FOUND`) and `ArticleNotFoundError` (`ARTICLE_NOT_FOUND`) from their
own layers instead of defining duplicates.

`COMPANY_ID_INVALID` is a blank or non-text company id when wiring the engine or an
adapter. `COMPANY_SCOPE_REQUIRED` is an adapter or a session used without a company
scope: it fails closed before touching the database. `COMPANY_SCOPE_CONFLICT` is an
attempt to rescope a session already scoped to another company.

A failure of the store or of the connection is a different question, so it has its
own hierarchy: `InfrastructureError`, also with a stable `code`. The PostgreSQL
adapter throws these with the original driver error as `cause`, so a caller tells
a race in the store from a defect in the engine by class and by `code` instead of
by prose. A rejected schema name is the caller's argument, not a failure of the
store, so it stays a `RangeError`. `catalog/postgres` exports the base along with
its subclasses.

| Error                            | `code`                        | Layer          |
| -------------------------------- | ----------------------------- | -------------- |
| `PostgresConstraintError`        | `POSTGRES_CONSTRAINT`         | infrastructure |
| `PostgresSchemaMismatchError`    | `POSTGRES_SCHEMA_MISMATCH`    | infrastructure |
| `PostgresStoreInconsistentError` | `POSTGRES_STORE_INCONSISTENT` | infrastructure |
| `PostgresTransactionCloseError`  | `POSTGRES_TRANSACTION_CLOSE`  | infrastructure |

The business rejections the adapter throws while translating keep their own code
—`ARTICLE_ALREADY_EXISTS`, `SKU_ALREADY_EXISTS`, `COMPATIBILITY_ALREADY_EXISTS`,
`SERVICE_ALREADY_EXISTS`— and now carry the driver error as `cause` too, so a
translation never loses the original.

The in-memory article adapter imports the two id errors from the application layer
to throw them: the owner accepted that dependency rather than moving the classes
and breaking the public hierarchy a second time (`S22`). The port documents the
rejection by `code`, because the domain cannot name an application error.

```ts
new Attribute("a-color", "  ");
// InvalidAttributeError: Atributo inválido: el nombre no puede estar vacío
```

## Scripts

- `pnpm build` — compile `src/` to `dist/` with declarations.
- `pnpm typecheck` — type-check source and tests without emitting.
- `pnpm test` — run the vitest suite.
- `pnpm format:check` — verify prettier formatting.
- `pnpm bench` — run the services benchmark (idempotency, concurrency and load) against
  the in-memory and PostgreSQL adapters; requires `pnpm build` and a local PostgreSQL.
  Accepts `--company <text>` for the company scope (default `bench`); see
  `bench/README.md`.
- `pnpm ui` — start the local services playground (HTTP API + static UI) on
  127.0.0.1, memory or PostgreSQL backend (`--port`, `--target`; see `ui/README.md`);
  requires `pnpm build`. Accepts `--company <text>` for the company scope (default
  `empresa-demo`); see `ui/README.md`.

From the monorepo root, `pnpm lint` runs oxlint and `pnpm format:check` verifies
prettier formatting.

## Pending

- Deleting an article removes its compatibility statements in the same command,
  in two port writes: statements first, then the article. The engine has no unit
  of work across aggregates; on Postgres both writes share the session, so a host
  that needs them to commit together wraps `remove` in `catalog.transaction`.

- Application commands for attributes; category, article, compatibility and service
  have them.
- Variant decisions still open (`docs/issues/005`): the format of a generated sku,
  how many variants a simple article may hold and whether renaming an article
  renames its variants.
- Cross-aggregate referential integrity stays a database concern. A category
  receives attribute names and the application layer resolves or creates them
  with a single read, so a missing attribute is not an error there. An article
  receives attribute names as well, but it never creates them: a name the engine
  does not know is `ATTRIBUTE_NOT_FOUND`. The real integrity remains the database
  foreign key.
- The canonical Marca/Modelo vocabulary is still pending (`v2-gaps`): service
  variant target values are free text validated only against existing attributes, so
  a typo in a brand or model leaves a variant that never matches.
- Logical delete is still pending for articles and categories (`v2-gaps` S5/T5).
- Company isolation is already implemented in the 14 tables, services included
  (`v2-gaps` S6/T2); the versioned migration for live schemas is still pending
  (`v2-gaps` T1).
- Prices, billing, work orders and stock deduction stay outside this engine:
  pricing and billing own base and per-variant prices, work orders own the line
  snapshot and lifecycle, and inventory owns stock and its deduction. The catalog
  only stores service definitions, variants, estimated time and spare references.
- `docs/issues/001` to `004` are open domain requirements; `001` is an owner
  decision: whether the attribute key (`attributeKey`) freezes when a category
  declares it, or a rename has to stay forbidden.
