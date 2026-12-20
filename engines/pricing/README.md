# Pricing — motor de precios

Motor de precios multiempresa del ERP modular: asocia precios por unidad vendible (`sellableId`
opaco) y por lista comercial, sin acoplarse a Catálogo, Party ni Billing. Todo importe usa el kernel
`@pazos-dev/money`. El host resuelve el `sellableId` (por ejemplo un `variantId` o un servicio) y
el `priceListId` que corresponda.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/pricing-core` | `packages/core` | Dominio de listas, precios y ofertas, comandos, consultas y adaptador en memoria |
| `@pazos-dev/pricing-postgres` | `packages/postgres` | Schema `pricing`, migraciones versionadas, RLS y adaptador PostgreSQL |

## Modelo

- **`SellableId`**: identificador opaco no vacío emitido por el host; es un string sin espacios en
  los extremos. Compara por valor (`equals`), expone `value` y `toJSON`. No conoce Catálogo ni otro
  motor.
- **`PriceList`**: `{ id, name, active }` inmutable. `create` normaliza el nombre con `trim` y usa
  `active: true` por defecto; `rename`, `activate` y `deactivate` devuelven una lista nueva y no
  tocan precios ya publicados. Una lista inactiva no admite altas ni cambios de precio ni resolución
  (`PRICE_LIST_INACTIVE`); su historial y las lecturas de lista siguen disponibles. Renombrar,
  activar o desactivar leen la lista con bloqueo de fila dentro de la unidad de trabajo
  (`findById(id, { forUpdate: true })` en Postgres) para que dos cambios concurrentes, por ejemplo
  renombrar y desactivar, conserven ambos efectos.
- **`PriceEntry`**: entrada append-only con `{ id, listId, sellableId, amount: Money, validFrom,
  validTo?, origin: "list" | "manual", supersedesId? }`. La vigencia es semiabierta
  `[validFrom, validTo)` sobre instantes UTC (`Date` finitos); `validTo` ausente o `null` en las
  props significa vigencia abierta y el getter devuelve `undefined`. El importe no puede ser
  negativo (cero permitido), es inmutable y la moneda es la de `amount` (`Money` del kernel). El
  único cambio permitido es `close(at)`: fija `validTo` una sola vez sobre una entrada abierta, con
  `at` estrictamente posterior a `validFrom`; después no se reabre ni se mueve. Las entradas no se
  borran.
- **`Offer`**: entidad separada y append-only con `{ id, sellableId, amount: Money, validFrom,
  validTo?, supersedesId? }`; no tiene `listId` y no compite con el precio de lista. Tiene las
  mismas reglas de importe, vigencia UTC, cierre único y no solape que `PriceEntry`, y resolución
  propia.
- **No solape**: dos entradas no pueden solaparse en `(empresa, listId, sellableId, moneda)` ni dos
  ofertas en `(empresa, sellableId, moneda)`. La vigencia `[from, to)` permite intervalos que solo
  se tocan (`to == from` del siguiente); una ventana abierta solapa con cualquier ventana posterior.
  La regla vive en `assertNoEntryOverlap` / `assertNoOfferOverlap` y en Postgres en constraints de
  exclusión.
- **`supersedesId`**: una entrada solo puede suceder a otra de la misma lista, `sellableId` y
  moneda; una oferta, a otra del mismo `sellableId` y moneda. No puede referenciarse a sí misma, ser
  un id desconocido ni apuntar a un ámbito incompatible (`INVALID_SUPERSEDES`). La coherencia se
  verifica en `assertEntrySupersedes` / `assertOfferSupersedes` y en los comandos.
- **Historia append-only**: `amount` y los demás campos no cambian; `validTo` es el único campo
  cerrable, una sola vez. `changePrice` cierra la vigencia anterior fijando su `validTo` en el
  `validFrom` de la entrada nueva y publica la nueva en una sola transacción; si algo falla se
  revierte el cierre, el alta y la clave de idempotencia. La entrada anterior solo se cierra si
  sigue abierta (actualización condicional), de modo que dos `changePrice` concurrentes no sustituyen
  el mismo precio: uno gana y el otro falla con `VALIDITY_ALREADY_CLOSED`.
- **Empresa y moneda por defecto**: cada instancia trabaja con un `PricingCompanyScope`
  (`{ companyId, actorId? }`, `companyId` obligatorio y normalizado con `trim`). La moneda por
  defecto se declara por empresa en `PricingConfig`; no hay moneda global obligatoria. Las listas
  son multi-moneda y la identidad de moneda incluye código y escala (`Money.currency`).
- **Idempotencia**: `addPrice`, `changePrice` y `addOffer` aceptan `idempotencyKey` opcional del
  host. La clave se registra en la misma unidad de trabajo del efecto con
  `(companyId, scope = companyId, operation, key)` y un fingerprint canónico SHA-256; un rollback
  descarta el registro para permitir el reintento.

## API pública

`@pazos-dev/pricing-core` exporta desde su raíz:

- Dominio: `SellableId`, `PriceList`, `PriceEntry`, `Offer`, `assertEntrySupersedes`,
  `assertOfferSupersedes`, `assertNoEntryOverlap`, `assertNoOfferOverlap`.
- Errores: `DomainError`, `PricingError`, `SellableIdError`, `PriceListError`, `PriceEntryError`,
  `OfferError`, `ApplicationError`, `PricingApplicationError`.
- Aplicación: `PricingCommands`, `PricingQueries`, `pricingFingerprint`.
- Adaptador: `InMemoryPricingRepository`.
- Tipos: `PricingErrorCode`, `PricingApplicationErrorCode`, `PriceOrigin`, `PriceListProps`,
  `PriceEntryProps`, `OfferProps`, `PricingConfig`, `DefaultCurrencySource`, `PricingCompanyScope`,
  `PricingCommandsOptions`, `CreatePriceListInput`, `AddPriceInput`, `ChangePriceInput`,
  `AddOfferInput`, `PriceListRepository`, `PriceEntryRepository`, `OfferRepository`,
  `IdempotencyRepository`, `IdempotencyKeyParts`, `IdempotencyClaimRequest`,
  `IdempotencyClaimResult`, `IdempotencyCompleteRequest`, `PricingRepositories`,
  `PricingUnitOfWork`, `PricingStore`.

`@pazos-dev/pricing-postgres` exporta `PostgresPricingRepository`, `PricingPostgresError`,
`loadPricingMigrations`, `runPricingMigrations`, `rollbackLastPricingMigration` y el tipo
`PricingCompanyScope` reexportado desde el core.

### Comandos (`PricingCommands`)

`new PricingCommands(store: PricingStore, options?: { generateId?: () => string })`. Los inputs
pueden traer `id`; si falta, se usa `generateId` y, si tampoco hay generador, falla con
`InvalidPricingCommandError` (`INVALID_COMMAND`). Un input que no sea objeto falla igual.

| Comando | Firma y semántica |
| --- | --- |
| `createPriceList` | `(input: CreatePriceListInput): Promise<PriceList>` con `{ id?, name, active? }`; el nombre se normaliza; id duplicado en la empresa → `PriceListAlreadyExistsError` |
| `renamePriceList` | `(id, name): Promise<PriceList>`; renombra con la fila bloqueada en la transacción para no perder un cambio concurrente de `active`, sin tocar precios; lista ausente → `PriceListNotFoundError` |
| `activatePriceList` / `deactivatePriceList` | `(id): Promise<PriceList>`; cambia `active` con la fila bloqueada en la transacción para no perder un renombre concurrente; lista ausente → `PriceListNotFoundError` |
| `addPrice` | `(input: AddPriceInput): Promise<PriceEntry>` con `{ id?, listId, sellableId, amount, validFrom, validTo?, origin?, supersedesId?, idempotencyKey? }`. `origin` por defecto `"list"`. Exige lista existente y activa, `supersedesId` coherente si viene y ausencia de solapes consultados con `findOverlapping` (no carga el historial completo); inserta la entrada |
| `changePrice` | `(input: ChangePriceInput): Promise<PriceEntry>` con `{ id?, supersedesId, listId, sellableId, amount, validFrom, validTo?, origin?, idempotencyKey? }`. Exige lista activa, entrada anterior existente y coherente; cierra solo la vigencia anterior con `validTo = validFrom` de la nueva, consulta solapes con `findOverlapping` e inserta la nueva. Todo en una transacción; el cierre condicional perdido o la entrada ya cerrada → `VALIDITY_ALREADY_CLOSED` |
| `closePrice` | `(id, at: Date): Promise<PriceEntry>`; cierra una entrada abierta una sola vez usando el cierre condicional por id y `validTo`; ausente → `PriceEntryNotFoundError`; ya cerrada o ventana inválida → error de dominio. No recibe clave de idempotencia |
| `addOffer` | `(input: AddOfferInput): Promise<Offer>` con `{ id?, sellableId, amount, validFrom, validTo?, supersedesId?, idempotencyKey? }`; independiente de las listas; valida `supersedesId` y solapes consultados con `findOverlapping` y agrega la oferta |
| `closeOffer` | `(id, at: Date): Promise<Offer>`; cierra una oferta abierta una sola vez usando el cierre condicional por id y `validTo`; ausente → `OfferNotFoundError`; ya cerrada o ventana inválida → error de dominio. No recibe clave de idempotencia |

`PricingCommands` trabaja siempre sobre el `PricingStore` recibido (con su ámbito de empresa); no
recibe `companyId` por comando.

### Consultas (`PricingQueries`)

`new PricingQueries(store: PricingStore, config: PricingConfig = {})`.

| Consulta | Firma y semántica |
| --- | --- |
| `resolve` | `(listId, sellableId, at: Date, currency?: Currency): Promise<PriceEntry \| null>`. Devuelve la única entrada vigente en `at` para `(listId, sellableId, currency)`; `at` es inclusivo en `validFrom` y exclusivo en `validTo`. Lista ausente → `null`; lista inactiva → `PRICE_LIST_INACTIVE`; sin moneda explícita usa el default de la empresa |
| `resolveMany` | `(listId, sellableIds: readonly (SellableId \| string)[], at: Date, currency?: Currency): Promise<readonly (PriceEntry \| null)[]>`. Una sola lectura batch por llamada (`findVigent`); preserva orden y duplicados de la entrada; un `sellableId` sin precio vigente da `null`; lista ausente devuelve `null` por cada objetivo; lista inactiva rechaza; arreglo vacío devuelve `[]` sin lectura |
| `resolveOffer` | `(sellableId, at: Date, currency?: Currency): Promise<Offer \| null>`. Resolución de ofertas independiente de listas; sin oferta vigente → `null` |
| `resolveOffers` | `(sellableIds, at: Date, currency?: Currency): Promise<readonly (Offer \| null)[]>`. Lectura batch de ofertas con orden y duplicados preservados; arreglo vacío → `[]` sin lectura |
| `getPriceList` | `(id): Promise<PriceList \| null>` |
| `listPriceLists` | `(): Promise<readonly PriceList[]>`; orden por `id` en orden de code point |
| `priceHistory` | `(listId, sellableId?): Promise<readonly PriceEntry[]>`; todas las entradas de la lista o de un `sellableId`, ordenadas por `validFrom` y luego `id` (code point); funciona con listas inactivas |
| `offerHistory` | `(sellableId?): Promise<readonly Offer[]>`; historial append-only de ofertas con el mismo orden |

Las consultas validan `at` (Date finito; si no, `InvalidPricingQueryError`), `sellableIds` (arreglo)
y `currency` (`Currency`). La moneda se resuelve antes de leer la lista: si no hay moneda explícita
y la empresa no tiene default configurado, falla con `DefaultCurrencyNotConfiguredError`
(`DEFAULT_CURRENCY_NOT_CONFIGURED`) incluso si la lista no existiera. No hay fallback oculto entre
artículos, variantes, listas ni entre lista y oferta.

### Configuración

`PricingConfig` es `{ defaultCurrency?: DefaultCurrencySource }`, donde `DefaultCurrencySource` es
un `ReadonlyMap<string, Currency>`, un `Readonly<Record<string, Currency | undefined>>` o una
función `(companyId: string) => Currency | undefined`. La búsqueda se hace por `companyId` de la
instancia. Un valor configurado que no sea `Currency` falla con `InvalidPricingQueryError`. Una
moneda explícita en la consulta no necesita el default de la empresa.

### Puertos y unidad de trabajo

- **`PriceListRepository`**: `insert(list)`, `update(list)`, `findById(id, options?)` (con
  `options.forUpdate: true` la fila queda bloqueada hasta el fin de la unidad de trabajo; los
  comandos de renombre/activación/desactivación lo usan para conservar cambios concurrentes),
  `list()`.
- **`PriceEntryRepository`**: `insert(entry)`, `closeOpen(id, validTo): Promise<boolean>` (cierre
  condicional: cierra solo la vigencia de la entrada abierta, nunca reemplaza sus campos
  inmutables, y devuelve `false` si no existe o ya estaba cerrada), `findById(id)`,
  `findOverlapping(listId, sellableId, currency, validFrom, validTo?)` (solapes del mismo ámbito y
  moneda con vigencia semiabierta `[from, to)`), `findByList(listId, sellableId?)` (historial),
  `findVigent(listId, sellableIds, at, currency)` (lectura batch, nunca una por ítem).
- **`OfferRepository`**: `insert(offer)`, `closeOpen(id, validTo): Promise<boolean>`,
  `findById(id)`, `findOverlapping(sellableId, currency, validFrom, validTo?)`,
  `list(sellableId?)` (historial), `findVigent(sellableIds, at, currency)` (lectura batch).
- **`IdempotencyRepository`**: `claim({ companyId, scope, operation, key, fingerprint })` devuelve
  `{ status: "acquired" }`, `{ status: "replayed", result }`, `{ status: "in_progress" }` o
  `{ status: "conflict" }`; `complete({ companyId, scope, operation, key, result })` marca la clave
  reclamada como completada y guarda el resultado.
- **`PricingRepositories`**: `{ priceLists, priceEntries, offers, idempotency }`.
- **`PricingUnitOfWork`**: `run<T>(work: (repositories: PricingRepositories) => Promise<T>): Promise<T>`,
  que corre el efecto y su clave idempotente en una sola transacción.
- **`PricingStore`**: extiende `PricingRepositories` y `PricingUnitOfWork`, y expone `scope:
  PricingCompanyScope`.

Las operaciones idempotentes usan `operation` estable `"add-price"`, `"change-price"` o
`"add-offer"`, `scope` igual al `companyId`, y un fingerprint SHA-256 del request calculado con
`pricingFingerprint(fields)`. La serialización canónica es JSON sin espacios con claves ordenadas
por code point, sin claves `undefined`, con `-0` normalizado a `0`, `bigint` como string y `Date`
como ISO; el hash es SHA-256 hexadecimal en minúsculas. El core implementa SHA-256 puro, sin
`node:crypto`. En los fingerprints de `addPrice`, `changePrice` y `addOffer` entran los campos del
pedido (incluido `id` si se envió y el `origin` por defecto `"list"`). Mismo fingerprint y clave:
replay del resultado guardado sin reejecutar efectos; fingerprint distinto: `IDEMPOTENCY_KEY_CONFLICT`;
clave reclamada en curso con el mismo fingerprint: `IDEMPOTENCY_IN_PROGRESS`; clave vacía o no
string: `INVALID_IDEMPOTENCY_KEY`; resultado guardado que no se puede reconstruir como entidad:
`INVALID_IDEMPOTENCY_RESULT`.

### Adaptador en memoria

`new InMemoryPricingRepository(scope: PricingCompanyScope)` implementa `PricingStore`. Cada
instancia está aislada a su empresa y no comparte estado con otras. `run` serializa las escrituras
en una cola y trabaja sobre una copia del estado: hace commit solo si el trabajo termina bien y
descarta la copia si falla, de modo que un error no deja efectos ni claves idempotentes. Las
lecturas ven solo el estado confirmado. Replica la validación de duplicados, lista existente,
solapes (con `findOverlapping` acotado), cierre condicional por id y `validTo` sin reemplazar la
entidad, y registro idempotente por clave compuesta.

## Errores

Los errores de dominio son instancias de una subclase de `PricingError` (`DomainError`) con `name`
y `code`; los de aplicación son instancias de `PricingApplicationError` (`ApplicationError`) con
`name` y `code`. El adaptador Postgres usa `PricingPostgresError` (`Error`) con `name` y sin `code`.

### Dominio

| `name` | `code` | Cuándo |
| --- | --- | --- |
| `InvalidSellableIdError` | `INVALID_SELLABLE_ID` | `SellableId` no es un string no vacío sin espacios en los extremos |
| `InvalidPriceListError` | `INVALID_PRICE_LIST` | props o nombre de lista inválidos, incluido `active` no booleano |
| `PriceListInactiveError` | `PRICE_LIST_INACTIVE` | alta/cambio de precio o `resolve`/`resolveMany` sobre una lista inactiva |
| `InvalidPriceEntryError` | `INVALID_PRICE_ENTRY` | props no objeto o inválidas: id/listId, `sellableId` que no es `SellableId`, `amount` que no es `Money`, `origin` fuera de `list \| manual` |
| `InvalidOfferError` | `INVALID_OFFER` | props no objeto o inválidas: id, `sellableId`, `amount` |
| `NegativePriceError` | `NEGATIVE_PRICE` | importe negativo en entrada u oferta (cero permitido) |
| `InvalidValidityWindowError` | `INVALID_VALIDITY_WINDOW` | instante inválido, `validTo <= validFrom` o cierre `<= validFrom` |
| `InvalidSupersedesError` | `INVALID_SUPERSEDES` | `supersedesId` mal formado, autorreferencia, desconocido o de ámbito incompatible |
| `OverlappingValidityError` | `OVERLAPPING_VALIDITY` | solape de vigencia en el mismo ámbito, en dominio o por exclusión Postgres |
| `ValidityAlreadyClosedError` | `VALIDITY_ALREADY_CLOSED` | cerrar una vigencia ya cerrada, o perder la condición de cierre abierto |

### Aplicación

| `name` | `code` | Cuándo |
| --- | --- | --- |
| `InvalidCompanyScopeError` | `INVALID_COMPANY_SCOPE` | ámbito sin `companyId` válido o con `actorId` inválido; o pedido idempotente de otra empresa |
| `InvalidPricingCommandError` | `INVALID_COMMAND` | input de comando no objeto o falta `id` sin `generateId` |
| `InvalidPricingQueryError` | `INVALID_QUERY` | `at` inválido, `sellableIds` no arreglo, `currency` no `Currency` o default configurado inválido |
| `PriceListAlreadyExistsError` | `PRICE_LIST_ALREADY_EXISTS` | alta con id de lista ya existente en la empresa |
| `PriceListNotFoundError` | `PRICE_LIST_NOT_FOUND` | lista ausente en renombrar/activar/desactivar/alta/cambio de precio |
| `PriceEntryAlreadyExistsError` | `PRICE_ENTRY_ALREADY_EXISTS` | alta de precio con id ya existente en la empresa |
| `PriceEntryNotFoundError` | `PRICE_ENTRY_NOT_FOUND` | cierre de una entrada inexistente |
| `OfferAlreadyExistsError` | `OFFER_ALREADY_EXISTS` | alta de oferta con id ya existente en la empresa |
| `OfferNotFoundError` | `OFFER_NOT_FOUND` | cierre de una oferta inexistente |
| `DefaultCurrencyNotConfiguredError` | `DEFAULT_CURRENCY_NOT_CONFIGURED` | consulta sin moneda explícita y empresa sin `defaultCurrency` |
| `IdempotencyKeyConflictError` | `IDEMPOTENCY_KEY_CONFLICT` | misma clave y operación con fingerprint distinto |
| `IdempotencyInProgressError` | `IDEMPOTENCY_IN_PROGRESS` | misma clave en estado `in_progress` y mismo fingerprint |
| `InvalidIdempotencyKeyError` | `INVALID_IDEMPOTENCY_KEY` | clave provista vacía o no string |
| `IdempotencyRecordNotFoundError` | `IDEMPOTENCY_RECORD_NOT_FOUND` | completar una clave sin reclamo `in_progress` |
| `InvalidIdempotencyResultError` | `INVALID_IDEMPOTENCY_RESULT` | el resultado idempotente guardado no se puede reconstruir como entidad |

### Postgres

| `name` | Cuándo |
| --- | --- |
| `InvalidCompanyScopeError` | constructor de `PostgresPricingRepository` con ámbito inválido, o transacción compartida cuyo `app.company_id` no coincide con el ámbito |
| `PricingMigrationError` | migración con nombre inválido o versión con dos nombres, sin `up`, sin `down` para rollback, ya aplicada con checksum distinto o ausente del repositorio |
| `InvalidPricingRowError` | una fila persistida no se puede reconstruir como entidad, o el registro idempotente quedó en un estado inesperado |

## Persistencia Postgres

- Schema `pricing`, migraciones `0001_init` (schema, tablas, exclusiones, FKs, índices y RLS) y
  `0002_amount_numeric` (importes a `numeric` conservando filas), cada una con `up`/`down` en
  `packages/postgres/migrations/`. El `up` de `0001` crea la extensión compartida `btree_gist` con
  `create extension if not exists btree_gist`; el `down` de `0001` elimina las cuatro tablas de
  negocio pero no el schema ni la extensión (son objetos compartidos de la base).
- `pricing.price_lists`: `company_id text not null`, `id text not null`, `name text not null`,
  `active boolean not null default true`, PK `(company_id, id)`.
- `pricing.price_entries`: `company_id`, `id`, `list_id`, `sellable_id`, `amount_minor_units
  numeric` (era `bigint` en `0001`, migrado por `0002`), `currency_code text`, `currency_scale
  smallint`, `valid_from timestamptz not null`,
  `valid_to timestamptz null`, `origin text` con check `in ('list', 'manual')`, `supersedes_id
  text`. PK `(company_id, id)`. Columna generada almacenada
  `validity tstzrange generated always as (tstzrange(valid_from, valid_to, '[)'))`. Checks:
  `price_entries_amount_non_negative` (`amount_minor_units >= 0` y texto canónico de dígitos:
  `amount_minor_units::text ~ '^[0-9]+$'`), `price_entries_currency_scale`
  (`currency_scale between 0 and 6`) y `price_entries_validity_window` (`valid_to is null or
  valid_to > valid_from`). FKs compuestas multiempresa: `price_entries_list_fk (company_id, list_id)` a
  `pricing.price_lists (company_id, id)` y `price_entries_supersedes_fk (company_id, supersedes_id)`
  a `pricing.price_entries (company_id, id)`. Exclusión `price_entries_validity_exclusion`
  `EXCLUDE USING gist (company_id WITH =, list_id WITH =, sellable_id WITH =, currency_code WITH =,
  currency_scale WITH =, validity WITH &&)`. Índices `price_entries_resolution_idx (company_id,
  list_id, sellable_id, currency_code, currency_scale, valid_from, valid_to)` y
  `price_entries_list_history_idx (company_id, list_id, valid_from, id)`.
- `pricing.offers`: `company_id`, `id`, `sellable_id`, `amount_minor_units numeric`, `currency_code
  text`, `currency_scale smallint`, `valid_from timestamptz not null`, `valid_to timestamptz null`,
  `supersedes_id text`. PK `(company_id, id)`. Columna generada `validity tstzrange [from, to)`.
  Checks `offers_amount_non_negative` (`amount_minor_units >= 0` y texto canónico de dígitos:
  `amount_minor_units::text ~ '^[0-9]+$'`), `offers_currency_scale`
  (`currency_scale between 0 and 6`) y `offers_validity_window` (`valid_to is null or valid_to >
  valid_from`). FK compuesta
  `offers_supersedes_fk (company_id, supersedes_id)` a `pricing.offers (company_id, id)`. Exclusión
  `offers_validity_exclusion` `EXCLUDE USING gist (company_id WITH =, sellable_id WITH =,
  currency_code WITH =, currency_scale WITH =, validity WITH &&)`. Índices
  `offers_resolution_idx (company_id, sellable_id, currency_code, currency_scale, valid_from,
  valid_to)` y `offers_history_idx (company_id, sellable_id, valid_from, id)`.
  La moneda en el schema se identifica por el par `(currency_code, currency_scale)`, igual que
  `Money.currency`; por eso la exclusión y las lecturas filtran ambos campos. `amount_minor_units`
  es `numeric` sin techo de 64 bits: el adaptador escribe `minorUnits.toString()` y reconstruye con
  `BigInt(...)` directamente desde el string del driver, nunca pasando por `number`.
- `pricing.idempotency_keys`: PK `(company_id, scope, operation, key)` con
  `request_fingerprint text not null`, `status text not null check (status in ('in_progress',
  'completed'))`, `operation_id uuid not null default gen_random_uuid()`, `claim_id uuid`,
  `claimed_at timestamptz`, `result_ref text`, `result jsonb`, `created_at timestamptz not null
  default now()`, `completed_at timestamptz` y `expires_at timestamptz not null default (now() +
  interval '30 days')`.
- `pricing.schema_migrations`: `version text primary key`, `name text not null`, `checksum text not
  null`, `applied_at timestamptz not null default now()`, `applied_by text not null`.
- **RLS**: `ENABLE` y `FORCE ROW LEVEL SECURITY` en `price_lists`, `price_entries`, `offers` e
  `idempotency_keys`, con política `tenant_isolation` para todo (`USING` y `WITH CHECK` contra
  `company_id = current_setting('app.company_id', true)`). `schema_migrations` queda fuera de RLS.

### Repositorio y transacciones

`PostgresPricingRepository` implementa `PricingStore`:

```ts
new PostgresPricingRepository(pool: Pool, scope: PricingCompanyScope)
PostgresPricingRepository.onTransaction(client: PoolClient, scope: PricingCompanyScope)
```

- En el modo pool, cada operación de repositorio abre una transacción, fija
  `select set_config('app.company_id', $1, true)` (contexto transacción-local) y hace commit o
  rollback; la conexión vuelve al pool sin ámbito. `store.run` agrupa todas las lecturas/escrituras
  del trabajo en una única transacción, incluida la clave idempotente.
- `onTransaction` se suma a una transacción abierta por el host: no hace `BEGIN`/`COMMIT` ni fija
  `app.company_id`; exige que el contexto ya coincida con el ámbito (si no,
  `PricingPostgresError` con `name: InvalidCompanyScopeError`) y cada `run` usa un savepoint
  `pricing_unit_of_work` para revertir solo su unidad de trabajo si falla, sin abortar la transacción
  del host.
- Las filas se reconstruyen a `PriceList`, `PriceEntry` y `Offer` con validación de dominio; una
  fila corrupta falla con `InvalidPricingRowError`. Los errores SQL se traducen a los errores de
  dominio/aplicación correspondientes: PK duplicada → `PriceListAlreadyExistsError` /
  `PriceEntryAlreadyExistsError` / `OfferAlreadyExistsError`; exclusión (`23P01`) →
  `OverlappingValidityError` (`OVERLAPPING_VALIDITY`), incluso cuando dos altas concurrentes pasan
  la consulta previa y la constraint decide el perdedor; FK de lista → `PriceListNotFoundError`; FK
  de `supersedes` → `InvalidSupersedesError`.
- Los comandos de lista que derivan una versión nueva leen con `findById(id, { forUpdate: true })`,
  que agrega `for update` a la lectura dentro de la transacción; el segundo comando espera el
  commit del primero y parte de la fila actualizada. `closeOpen(id, validTo)` actualiza solo
  `valid_to` con `where id = $1 and valid_to is null`, y `findOverlapping` usa
  `validity && tstzrange($from, $to, '[)')` sobre las columnas del ámbito para aprovechar el índice
  GiST de exclusión sin leer el historial completo.
- La idempotencia usa `insert ... on conflict (company_id, scope, operation, key) do nothing`;
  si la fila ya existe la lee con `for update` y decide replay/conflicto/en curso por fingerprint y
  estado. `complete` actualiza a `completed` con `result` JSONB solo si sigue `in_progress`.

### Migraciones

- `loadPricingMigrations(directory?)` lee los archivos `NNNN_<nombre>.{up,down}.sql` del paquete en
  orden de versión, exige `.up.sql` por versión y nombres coherentes, y calcula el checksum SHA-256
  del contenido del `up`. Cualquier archivo inválido falla con `PricingMigrationError`.
- `runPricingMigrations(pool, { appliedBy? })` devuelve `{ applied }`. Toma un bloqueo consultivo
  (`pg_advisory_lock` sobre una clave derivada de `pricing.schema_migrations`), crea el schema y el
  libro si faltan, verifica que toda versión aplicada exista y conserve su checksum antes de tocar
  nada, y aplica cada migración pendiente en su propia transacción registrando versión, nombre,
  checksum, fecha y autor (`appliedBy`, por defecto `pricing-migrations`). Es idempotente y dos
  ejecuciones concurrentes no aplican dos veces la misma versión.
- `rollbackLastPricingMigration(pool)` revierte la última versión aplicada ejecutando su `down` y
  borrando la fila del libro en una transacción; devuelve la versión o `null` si no hay nada
  aplicado. Es para desarrollo/tests.

## Tests y base descartable

Los tests de core son `node:test` sobre `dist/` sin base de datos. Los de Postgres corren contra
PostgreSQL real con un rol de aplicación sin `BYPASSRLS` y no leen `DATABASE_URL` ni otra conexión
de la aplicación:

- `scripts/run-tests.mjs` descubre `tests/**/*.test.mjs`, pide una base descartable con
  `scripts/ensure-test-database.mjs` y ejecuta `node --test --test-concurrency=1` (serial, porque
  cada archivo reinicia el schema `pricing`).
- **Sin `PRICING_TEST_DATABASE_URL`**: levanta un cluster Postgres descartable en `tmpdir` con
  `initdb`/`pg_ctl` en `127.0.0.1` y un puerto libre, autenticación `trust`, UTF8 y locale `C`, y lo
  detiene y borra al terminar. Requiere los binarios `initdb`, `pg_ctl` y `pg_isready`.
- **Con `PRICING_TEST_DATABASE_URL`**: la usa solo como servidor administrativo; crea una base
  temporal única `pricing_test_<16 hex>`. Sobre esa base temporal, el soporte de tests crea un rol
  `pricing_app_<16 hex>` con password efímero al preparar el schema. Al terminar se borran la base y
  el rol; la base apuntada no se usa para los tests ni se tocan sus datos.
- Con `NODE_ENV=production` el runner se niega a arrancar. `tests/support/database.mjs` rechaza
  cualquier URL de tests que no apunte a una base temporal `pricing_test_<16 hex>`.
- Cada archivo parte el schema `pricing` desde cero con las migraciones del paquete, crea el rol de
  aplicación con permisos solo sobre las cuatro tablas de negocio y prueba paridad con memoria,
  constraints (solapes, exclusiones concurrentes, FKs compuestas, checks de importe entero no
  negativo), migraciones (idempotencia, checksum, `up → down → up`, concurrencia), transacción
  compartida, idempotencia concurrente, concurrencia de listas (renombre + desactivación conservan
  ambos cambios), solapes dirigidos y mapeo de `23P01`, importes por encima de `2^63-1` y de `10^30`,
  cierre condicional por id sin reescribir campos inmutables, RLS (aislamiento, deny by default sin
  contexto, contexto ajeno en `WITH CHECK`, alternancia en pool de una conexión, job de background y
  rol sin `BYPASSRLS`).

## Alcance y relación con el borrador anterior

Fuera de alcance: datos de artículo, variante o servicio (Catálogo); reglas complejas de listas por
cliente o canal (el `defaultPriceListId` en Party es un id opaco); impuestos; conversión de moneda o
cotizaciones; congelar el precio de transacción (Billing copia el snapshot de precio, moneda y
cotización en la línea).

El borrador [`odd/tasks/precios.md`](../../odd/tasks/precios.md) quedó superado por este plan y por
el código de `engines/pricing`: el sujeto es `sellableId` opaco sin herencia artículo→variante, el
dueño es el motor de precios y no el catálogo, y no se implementa la herencia S1 de ese borrador.
Se conservan de la idea original el historial append-only, los importes en unidades menores con
`Money` y el precio de transacción congelado en la venta.

## Plan y especificaciones

- Plan de la tarea: [`odd/tasks/pricing.md`](odd/tasks/pricing.md) (spec S4 del plan maestro).
- Contratos transversales: [`docs/multiempresa.md`](../../docs/multiempresa.md),
  [`docs/migraciones.md`](../../docs/migraciones.md),
  [`docs/idempotencia.md`](../../docs/idempotencia.md).
- Estándar de ingeniería: [`docs/engineering-standard.md`](../../docs/engineering-standard.md).

## Tests y gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier (no incluye Markdown)
```

Para correr solo un paquete: `pnpm --filter @pazos-dev/pricing-core test` o
`pnpm --filter @pazos-dev/pricing-postgres test` (el segundo necesita PostgreSQL; ver arriba).
