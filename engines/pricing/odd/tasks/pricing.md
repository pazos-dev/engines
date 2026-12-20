# Pricing — motor de precios

Documento de sesión de la tarea T4 del plan maestro `odd/tasks/erp-modular.md`: motor de precios por
unidad vendible (`sellableId`), multiempresa, en `engines/pricing` con `@pazos-dev/pricing-core` y
`@pazos-dev/pricing-postgres`. Estado: T4 completa (T4.1–T4.5 hechas el 2026-12-19; ver `## Log`).

## Cómo retomar

- Tarea **T4** · Specs **S4** · Fase 2 · depende de T1 (`@pazos-dev/money`) y T2
  (`docs/multiempresa.md`, `docs/migraciones.md`).
- Superficie de edición: `engines/pricing/**` y `odd/tasks/precios.md`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro (D1); el
  `sellableId` llega opaco desde el host.
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S4** — Pricing por variante comercial:
  > "Correcto, pero el precio debe asociarse a la variante comercial, no solamente al artículo."
  > "Utilizaría una referencia opaca como `sellableId`, que el host resuelve normalmente a un
  > `variantId`."
  > "Esto también permitiría gestionar precios de servicios sin acoplar Pricing a Catalog."
  > "garantizaría que no existan dos precios vigentes ambiguos para la misma variante, moneda y lista."

## Decisiones heredadas del plan maestro

- **D1** — Monolito modular; Pricing referencia ids opacos y no conoce al catálogo ni a otro motor.
- **D3** — `@pazos-dev/money`: todo importe y factor de Pricing usa el kernel compartido.
- **D7** — `sellableId` opaco (variante comercial o servicio/variante de servicio); listas, moneda y
  vigencia `[from, to)` sin solapes por `(empresa, lista, sellableId, moneda)` mediante constraint de
  exclusión en el adaptador; cambios append-only; resolución determinista por fecha y en lote. Elimina
  la herencia artículo→variante del borrador `odd/tasks/precios.md`.
- **D16** — Superficie exclusiva `engines/pricing/**` y `odd/tasks/precios.md`.
- **D17** — Migraciones versionadas y tests de concurrencia.

## Modelo y contrato

- **Configuración del motor** — `defaultCurrency` se declara **por empresa** en el ámbito de la
  instancia del motor (`PricingConfig` recibida al instanciar, con mapa `companyId → Currency` o
  resolvedor equivalente inyectado por el host); no hay una moneda global obligatoria para todas las
  empresas. `resolve`, `resolveMany`, `resolveOffer` y `resolveOffers` usan la moneda por defecto de
  la empresa cuando no reciben moneda explícita; si la empresa no tiene default configurado, fallan
  con el error nombrado `DEFAULT_CURRENCY_NOT_CONFIGURED`. Las listas son multi-moneda: una misma
  lista admite precios en distintas monedas.
- **`PriceList`** — `{ id, name, active }`; agrupa precios comerciales. Un alta/edición de lista no
  toca precios ya publicados.
- **`PriceEntry`** — entrada append-only: `{ id, listId, sellableId, amount: Money, validFrom,
validTo? (null = abierta), origin: "list" | "manual", supersedesId? }`, con `validFrom`/`validTo`
  como instantes UTC y vigencia `[validFrom, validTo)`. `amount` y el resto de los campos son
  inmutables; la única modificación controlada es fijar `validTo` (de `null` a un instante posterior a
  `validFrom`) para cerrar la vigencia, sin reabrirla ni moverla después. Una entrada no se borra. La
  moneda es la de `amount` (`Money` del kernel).
- **`Offer`** — entidad separada y append-only: `{ id, sellableId, amount: Money, validFrom,
validTo? (null = abierta), supersedesId? }`, también con instantes UTC `[validFrom, validTo)` y
  `validTo` cerrable una sola vez; sin `listId`. Tiene resolución propia y no compite con el precio
  de lista; el host decide qué oferta usar.
- **Resolución** — `resolve(listId, sellableId, at, currency?)` determinista (una sola entrada
  vigente para `(empresa, lista, sellableId, moneda)` en el instante UTC `at`);
  `resolveOffer(sellableId, at, currency?)` equivalente sobre ofertas; `resolveMany` y
  `resolveOffers` en lote para listados (nunca una lectura por ítem); límite `[validFrom, validTo)`
  con `to` excluyente. Sin `currency` se usa la moneda por defecto configurada para la empresa.
  Sobre una lista desactivada, `resolve`/`resolveMany` rechazan con `PRICE_LIST_INACTIVE`; las
  consultas de historial siguen funcionando.
- **Comandos** — crear/renombrar/activar/desactivar lista; agregar precio con vigencia; cambiar
  precio con la operación atómica `changePrice` que cierra la vigencia anterior y publica la nueva
  dentro de la misma transacción (si falla una parte, se revierte todo); cerrar vigencia; agregar
  oferta con ventana; cerrar vigencia de oferta; `addPrice`, `changePrice` y `addOffer` aceptan
  clave de idempotencia opcional del host; consultas de historial append-only.
- **Reglas de validación** — importe negativo rechazado (`NEGATIVE_PRICE`); importe cero permitido;
  `validTo` debe ser posterior a `validFrom` (`INVALID_VALIDITY_WINDOW`); `PriceEntry.supersedesId`
  debe referenciar una entrada de la misma empresa, lista, `sellableId` y moneda (y
  `Offer.supersedesId` una oferta de la misma empresa, `sellableId` y moneda); lista desactivada no
  admite `addPrice`/`changePrice` (`PRICE_LIST_INACTIVE`) pero su historial sigue consultable.
- **Puertos** — `PriceListRepository`, `PriceEntryRepository`, `OfferRepository` (o el que fije el
  diseño concreto).
- **Entrada de la resolución** — `sellableId` es un string opaco; Pricing nunca consulta Catalog,
  Party ni Billing. El host resuelve el `sellableId` (por ejemplo `variantId` de un artículo o
  servicio) y el `priceListId` asignado al cliente si corresponde.

## Invariantes

- Sin solapes de vigencia por `(empresa, lista, sellableId, moneda)` en entradas ni por
  `(empresa, sellableId, moneda)` en ofertas, en ningún instante UTC: validación en dominio y
  constraint de exclusión en Postgres que rechaza dos altas concurrentes aunque el dominio lea antes
  de escribir.
- Un único precio vigente por consulta; `resolve` y `resolveOffer` devuelven `null` si no hay
  entrada vigente (no hay fallback oculto entre artículos, variantes ni entre lista y oferta).
- Los importes usan `Money` de `@pazos-dev/money`; nada de `number` para dinero; importe negativo
  rechazado y cero permitido.
- Los cambios de precio y ofertas son append-only: `amount` y demás campos no cambian; `validTo` es
  el único campo cerrable, una sola vez y de forma controlada. Se conserva historial consultable con
  vigencia y origen.
- `changePrice` cierra la vigencia anterior y publica la nueva en una sola transacción, con la
  vigilancia de la exclusión y de la clave de idempotencia si se recibe; el cierre del precio
  anterior usa actualización condicional (solo si sigue vigente/abierto) para que dos `changePrice`
  concurrentes no sustituyan el mismo precio anterior.
- `addPrice`, `changePrice` y `addOffer` aceptan clave de idempotencia opcional del host con el
  contrato de `docs/idempotencia.md`: PK `(company_id, scope, operation, key)`, fingerprint canónico
  SHA-256 y errores `IDEMPOTENCY_KEY_CONFLICT` / `IDEMPOTENCY_IN_PROGRESS`.

## Fuera de alcance

Datos de artículo, variante o servicio (Catálogo); listas por cliente o canal como reglas de
resolución complejas (futuro motor de reglas sobre listas; el `defaultPriceListId` en Party es un id
opaco); impuestos; conversión de moneda o lookup de cotizaciones; congelar precio de transacción
(Billing copia el snapshot de precio, moneda y cotización en la línea).

## Relación con `odd/tasks/precios.md`

El borrador `odd/tasks/precios.md` (dueño original catálogo, luego movido a `odd/tasks`) queda
superado por este plan: cambia el sujeto a `sellableId` sin herencia artículo→variante, cambia de
motor a `engines/pricing`, mantiene la idea de append-only, `Money` en unidades menores y precio de
transacción congelado en la venta. En T4.5 se marca el borrador con un puntero a este documento (no se
implementa nada de su S1 viejo de herencia).

## Adaptador Postgres

- Schema `pricing`, migraciones `up`/`down`, tablas `price_lists`, `price_entries` y `offers`,
  índices para resolución por instante y lote.
- Extensiones y exclusión: `CREATE EXTENSION IF NOT EXISTS btree_gist` en la migración inicial;
  columnas `valid_from timestamptz not null` y `valid_to timestamptz null`, con `validity tstzrange`
  generada como `tstzrange(valid_from, valid_to, '[)')`. `price_entries` con
  `EXCLUDE USING gist (company_id WITH =, list_id WITH =, sellable_id WITH =, currency WITH =,
validity WITH &&)`; `offers` con `EXCLUDE USING gist (company_id WITH =, sellable_id WITH =,
currency WITH =, validity WITH &&)`.
- Integridad referencial multiempresa: PK `(company_id, id)` en las tres tablas; FK compuesta
  `price_entries (company_id, list_id) REFERENCES pricing.price_lists (company_id, id)`, y
  `price_entries (company_id, supersedes_id) REFERENCES pricing.price_entries (company_id, id)` y
  `offers (company_id, supersedes_id) REFERENCES pricing.offers (company_id, id)`.
- Transacciones: `changePrice` (cerrar vigencia anterior con `UPDATE` condicional + insertar nueva +
  registro de idempotencia) corre en una única transacción; un fallo revierte todo y un cierre que
  no afecta la fila esperada se rechaza como carrera perdida.
- Idempotencia: tabla `pricing.idempotency_keys` con PK `(company_id, scope, operation, key)` y
  fingerprint canónico, escrita en la misma transacción que el alta.
- RLS `ENABLE` + `FORCE` + `USING`/`WITH CHECK` (D2).
- Adaptador en memoria con paridad de contrato; runner idempotente y tests de concurrencia.

## Tasks

- **T4.1** · S4 · worker · `feat(pricing): scaffold pricing engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles, `tests/public-api.test.mjs`.
- **T4.2** · S4 · worker · `feat(pricing): add price list, entry and offer domain` — `SellableId`
  opaco, `PriceList`, `PriceEntry`, `Offer`, vigencia `[from, to)` sobre instantes UTC, reglas de no
  solape, validaciones (importe negativo/cero, `validTo > validFrom`, `supersedesId` coherente,
  lista inactiva), cierre controlado de `validTo`, errores nombrados y tests de
  límites/inmutabilidad.
- **T4.3** · S4 · worker · `feat(pricing): add commands, queries and memory adapter` — comandos de
  lista/precio/oferta incluido `changePrice` atómico; `resolve`, `resolveMany`, `resolveOffer` y
  `resolveOffers` por instante con `defaultCurrency` por empresa; clave de idempotencia en
  `addPrice`/`changePrice`/`addOffer`; adaptador en memoria; tests de contrato.
- **T4.4** · S4 · worker · `feat(pricing): persist prices in postgres with exclusion constraint` —
  schema, migraciones (`btree_gist`, `tstzrange`, exclusiones de entradas y ofertas, FKs compuestas,
  `pricing.idempotency_keys`), RLS, transacción de `changePrice`, tests de concurrencia y paridad.
- **T4.5** · S4 · worker · `docs(pricing): document pricing model and retire old draft` — README con
  modelo, puertos, errores y esquema; puntero en `odd/tasks/precios.md` al plan nuevo; verificación
  final de gates.

## Decisiones cerradas (antes de T4.1)

- **Moneda** (2026-12-19; ampliada con la revisión de la PR #75) — lista multi-moneda: cada
  `PriceEntry` lleva su `Money` con moneda; `defaultCurrency` se configura por empresa en la instancia
  del motor (no global obligatoria) y las consultas la usan cuando no reciben moneda explícita.
  Unicidad por `(empresa, lista, sellableId, moneda, vigencia)`.
- **Oferta** (2026-12-19) — entidad `Offer` separada con resolución propia
  (`resolveOffer`/`resolveOffers`); no compite con el precio de lista.
- **Exclusión** (2026-12-19; revisión de la PR #75) — `EXCLUDE USING gist` con extensión `btree_gist`
  declarada en la migración inicial; entradas por `(company_id, list_id, sellable_id, currency,
validity)` y ofertas por `(company_id, sellable_id, currency, validity)`, sobre `validity
tstzrange` `[from, to)` con instantes UTC.
- **Idempotencia** (2026-12-19) — `addPrice`, `changePrice` y `addOffer` aceptan clave de
  idempotencia opcional del host según `docs/idempotencia.md`, implementada en T4.3 (memoria) y T4.4
  (Postgres).
- **Revisión de la PR #75** (2026-12-19) — incorporadas las aclaraciones P1–P6: vigencia con
  instantes UTC (`tstzrange`), `changePrice` atómico y `validTo` cerrable de forma controlada,
  moneda por defecto por empresa, reglas de validación (negativo/cero, ventana, inactiva,
  `supersedesId`), FKs compuestas multiempresa y sincronización del plan maestro.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5).
- **L2** — Decisiones del dueño (2026-12-19), respuestas textuales: "cada modena recibe subentrada
  pero tiene una por defaul uqe se declara la instanciar en motor en configuraciones." · "Entidad
  separada Offer" → "Offer separada, resolución propia" · "Clave en T4.3" · "Lista multi-moneda,
  default del motor". Cerradas en `## Decisiones cerradas`; el abierto de la constraint se resolvió
  técnicamente con `btree_gist` + `EXCLUDE USING gist`.
- **L3** — Revisión de la PR #75 (2026-12-19), incorporada al plan: P1 fechas con instantes UTC
  (`tstzrange`); P2 `changePrice` atómico (cerrar vigencia + insertar nueva en una transacción) y
  `validTo` mutable solo para cerrar; P3 moneda predeterminada por empresa; P4 validaciones
  (negativo rechazado, cero permitido, `validTo > validFrom`, lista desactivada no disponible para
  nuevas operaciones pero consultable, `supersedesId` coherente); P5 FK compuesta de `price_entries`
  a `price_lists` con `company_id`; P6 sincronización de `odd/tasks/erp-modular.md` (Offer entidad
  aparte, moneda por empresa, sin origen `offer` en `PriceEntry`).
- **L4** — Segunda revisión de la PR #75 (2026-12-19), notas para la implementación: `changePrice`
  cierra el precio anterior con actualización condicional dentro de la transacción para impedir dos
  sustituciones concurrentes del mismo precio; evaluar en T4.2/T4.3 si una oferta con `validTo` ya
  fijada puede acortarse para cancelación anticipada (por ahora rige el cierre único desde
  abierta).
- **L5** — T4.1 hecha (2026-12-19): commit `818acd9` (scaffold de `engines/pricing`: paquetes core y
  postgres, tsconfigs, barriles, `tests/public-api.test.mjs` y lockfile) y commit `70bf9bc` (links al
  plan en README de paquetes). Gates observados por el padre: `pnpm check`, `pnpm lint` y
  `pnpm format:check` verdes. Revisión nativa aprobada y reconocida (`review-ed6844097960da6a`,
  risk medium, lentes risk+readability); informativas: R2-001 corregida en `70bf9bc` y R2-002
  (`tsconfig.build.json` redundante) sin cambio. Verificador independiente reportó gap de links
  corregido y no pudo ejecutar comandos en su sandbox (los gates quedaron observados por el padre).

- **L6** — T4.2 hecha (2026-12-19, commit `f5808e3`): dominio en `packages/core/src/domain` con
  `SellableId`, `PriceList`, `PriceEntry`, `Offer`, vigencia UTC `[from, to)`, cierre controlado de
  `validTo`, errores nombrados (`INVALID_SELLABLE_ID`, `INVALID_PRICE_LIST`, `PRICE_LIST_INACTIVE`,
  `INVALID_PRICE_ENTRY`, `INVALID_OFFER`, `NEGATIVE_PRICE`, `INVALID_VALIDITY_WINDOW`,
  `INVALID_SUPERSEDES`, `OVERLAPPING_VALIDITY`, `VALIDITY_ALREADY_CLOSED`) y helpers de no solape y
  coherencia de `supersedesId`. 25 tests verdes en `pricing-core`; `pnpm check`, `pnpm lint` y
  `pnpm format:check` verdes. Assess RDD: riesgo medium, `reviewDue: false` (under budget), sin
  verificador independiente; self-verification del writer + gates del padre. Slice de 1662 líneas
  en un solo work-unit (T4.2); registrar el corte de entrega al publicar la PR.

- **L7** — T4.3 hecha (2026-12-19, commit `5ab9e85`): aplicación en `packages/core/src/application` y
  adaptador en memoria (`InMemoryPricingRepository`) con puertos `PriceListRepository`,
  `PriceEntryRepository`, `OfferRepository` e `IdempotencyRepository`; comandos de lista/precio/oferta
  con `changePrice` atómico y rollback, `PRICE_LIST_INACTIVE` en altas/cambios y resolución;
  `resolve`/`resolveMany`/`resolveOffer`/`resolveOffers`; `defaultCurrency` por empresa con
  `DEFAULT_CURRENCY_NOT_CONFIGURED`; idempotencia SHA-256 pura con `(companyId, scope, operation,
key)`, replay/conflicto/en curso; historial append-only. 48 tests verdes en `pricing-core`; gates
  verdes; assess RDD medium `reviewDue: false` (under budget), self-verification del writer y gates
  del padre. Slice de 2840 líneas en un work-unit.

- **L8** — T4.4 hecha (2026-12-19, commit `9dbe95c`, enmienda del `3722c1d` original):
  `packages/postgres` con `migrations/0001_init.{up,down}.sql` (`btree_gist`, `tstzrange` generado,
  exclusiones de entradas y ofertas, PK/FKs compuestas, `pricing.idempotency_keys`, RLS forzada en
  las cuatro tablas), runner con checksum/bloqueo consultivo/rollback, `PostgresPricingRepository`
  con transacciones por empresa, `changePrice` atómico condicional e idempotencia, y 23 tests contra
  Postgres real. Dependencia `@pazos-dev/money` añadida a `pricing-postgres` (lockfile solo ese
  importer). Revisión nativa aprobada y reconocida (`review-dcc6a0d33add23ab`, riesgo medium, lentes
  risk/resilience/reliability) tras corrección acotada R1-001 (rol de prueba único por base temporal
  `pricing_app_<hex>` con password efímero y limpieza, sin tocar el rol global fijo); informativas
  R3-001, R3-002, R4-001 y R4-002 sin cambio. Verificador independiente no pudo ejecutar comandos en
  su sandbox (gates observados por el padre: `pnpm check`, `pnpm lint` y `pnpm format:check` verdes;
  suite postgres 23/23 tras la corrección) y señaló el contrato de códigos de migración
  (`MIGRATION_CHECKSUM_MISMATCH` / `MIGRATION_MISSING`) que en Party también es un error genérico
  heredado. Slice de 3117 líneas.

- **L9** — T4.5 hecha (2026-12-19, commit `7bee5e4`): README completo de `engines/pricing` (modelo,
  API, catálogo de errores, schema/migraciones/RLS, idempotencia, tests y alcance), READMEs de
  core/postgres actualizados, `odd/tasks/precios.md` marcado superado con puntero al plan y fix del
  path de skill en `AGENTS.md`; documentadas las precisiones reales (moneda con código+escala,
  `validTo` getter `undefined`, `resolveMany` y orden de moneda/lista, cierre permitido en lista
  inactiva, error de migración genérico heredado de Party). Gates verdes (`pnpm check`, `pnpm lint`,
  `pnpm format:check`; hubo un fallo previo de `pnpm check` por el flake conocido de `identity-node`
  y el rerun salió verde). Assess RDD medium `reviewDue: false` (under budget). Cierra T4 y la Fase 2.

- **L10** — Revisión de la PR #77 (2026-12-20), commit `c531528` con correcciones P1–P4 más el
  hallazgo de revisión nativa: P1 bloqueo de fila (`SELECT ... FOR UPDATE`) en mutaciones de lista;
  P2 `findOverlapping` acotado por ámbito y rango GiST reemplazando escaneos completos, con mapeo
  `23P01` a `OverlappingValidityError`; P3 importes en `numeric` mediante migración nueva
  `0002_amount_numeric` (la `0001` queda intacta) con check de entero canónico
  `amount_minor_units::text ~ '^[0-9]+$'`, escritura string y lectura `BigInt(...)` directa; P4
  `closeOpen(id, validTo)` unificado en memoria y Postgres. 52 tests de core y 30 de Postgres reales
  verdes; gates verdes; revisión nativa aprobada y reconocida en la línea sucesora
  `review-548bd8d836ebb8f4` (tras `recover` con disposición `scope_changed`), con informativas
  R4-001 (ventana de rewrite/locks de `0002`) y R4-002 (`down` de `0002` falla con importes fuera de
  64 bits). Verificador independiente no pudo correr Postgres en su sandbox y observó que falta un
  test de la rama `activate`; la carrera rename/deactivate sí quedó cubierta.
