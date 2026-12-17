# Plan de implementación · Servicios en el catálogo

Handoff para ejecutar en una sesión nueva. Fuente de verdad de las specs: `odd/tasks/servicios.md`
(este archivo las replica completas con el último ajuste: el tiempo estimado es opcional). Rama y
estado del repo al preparar este plan: `feat/jerarquia-de-categorias`, último commit `0095219`
(`feat(catalog): expose category hierarchy query`), sin mergear.

## Cómo arrancar en la sesión nueva

1. Leer `AGENTS.md` de la raíz y `engines/catalog/AGENTS.md`, `docs/engineering-standard.md` y
   `skills/pragmatic-engineering/SKILL.md` + referencias que apliquen (guards-and-rules, testing, etc.).
2. Leer este archivo completo y `engines/catalog/odd/tasks/servicios.md` (Log L1–L11).
3. Revisar `git status` (ver «Estado del repo» abajo) y no tocar los untracked ajenos.
4. Ejecutar T0 y después T1 → T2 → T3 → T4 → T5 en orden; un commit por tarea.
5. Al cerrar cada tarea, anotar el SHA en `## Tasks` de `servicios.md` y la evidencia en su `## Log`.

Prompt sugerido: «Implementá el plan de `engines/catalog/odd/tasks/plan-servicios-implementacion.md`
en `engines/catalog`, tarea por tarea, con TDD y commits por tarea; no hagas push ni PR.»

## Estado del repo al preparar el plan

- Rama actual: `feat/jerarquia-de-categorias` (6 commits sobre `main`, sin mergear; último `0095219`).
- Cambios ya hechos en sesiones previas, **sin commitear**:
  - Fix de borrado de artículo (`src/core/application/article/articleCommands.ts` + tests +
    `README.md`): `ArticleCommands.remove` limpia los enunciados de compatibilidad con
    `CompatibilityRepository.removeByArticleId` (4to parámetro del constructor). Verificado con
    `pnpm typecheck`, `pnpm test` (47 archivos, 665 tests), `pnpm lint` y `pnpm format:check`.
  - Documentos untracked: `engines/catalog/odd/tasks/servicios.md`, `v2-gaps.md`,
    `docs/engine-fit-system-tech-v2.md` y `odd/tasks/precios.md` (raíz del monorepo).
- También hay untracked de trabajo paralelo ajeno a este plan (`engines/billing/`, `engines/pricing/`,
  `engines/party/`, `engines/treasury/`, `engines/valuation/`, `odd/tasks/arquitectura-transversal.md`,
  `erp-modular.md`, `money-kernel.md`, `engines/inventory/odd/tasks/integracion-facturacion.md`). **No
  tocarlos ni agregarlos a commits de este plan.**
- Recomendación para T0: pedir al dueño si los cambios del fix de borrado + docs se commitean como
  baseline en un commit aparte antes de crear la rama `feat/servicios-catalogo`; nunca mezclarlos en
  los commits T1–T5. Si no hay autorización de commit, dejar el árbol como está y commitear solo los
  archivos de cada tarea.
- Postgres local: el harness usa `CATALOG_PG_URL` con fallback
  `postgresql://postgres:postgres@127.0.0.1:5432/postgres`; en la sesión previa respondía en
  `127.0.0.1:5432`. `pnpm test` del catálogo corre unit + integración (47 archivos / 665 tests al
  preparar el plan).

## Decisiones cerradas del dueño

- **Precio fuera del catálogo.** El precio es entidad propia, de pricing/facturación (`engines/pricing`
  / `engines/billing` en trabajo paralelo, fuera de este plan). El catálogo no guarda dinero.
- **Servicio como agregado propio `Service`**, separado de `Article`: sin variantes comerciales de
  artículo, sin sku, sin atributos de categoría, sin compatibilidad de artículo ni stock.
- **Sin atributos de categoría.** El servicio no hereda ni guarda los atributos/valores de la categoría.
- **Categoría = alcance.** `categoryId` es la categoría del equipo a la que se ofrece (aplica a esa
  categoría y su subárbol); es opcional: `null` = todo el catálogo.
- **Variantes por Marca/Modelo en el catálogo.** `ServiceVariant` con objetivo de pares
  `{ attributeId, value }` (Marca, o Marca+Modelo, etc.); gana la más específica (más pares); empate de
  variantes distintas = `SERVICE_VARIANT_AMBIGUOUS`. Pricing guarda el precio por `serviceId` (base) o
  por id de variante.
- **Tiempo estimado opcional y en el catálogo.** `Service.estimatedTimeMin` y
  `ServiceVariant.estimatedTimeMin` son `number | null`: entero positivo si se declara, `null` si no.
  La variante sin tiempo hereda el del servicio; si ninguno declara, el tiempo efectivo es `null`. Sin
  defaults inventados.
- **Repuestos: categorías + extras.** `spareCategoryIds` (una o más categorías de repuesto, con
  subárbol; opcional) da los candidatos; `sparePartIds` (artículos puntuales; opcional) suma extras que
  no encajan en la categoría. Sin ninguno = servicio sin repuestos (ej. desbloqueo).
- **Filtrado por modelo = host.** El catálogo guarda ids/categorías; el host expande los subárboles
  (`ArticleQueries` por categoría), suma extras, y filtra con `CompatibilityQueries` + stock de
  inventario. El catálogo no conoce el modelo de la orden ni descuenta stock.
- **Enlace con órdenes de trabajo.** Motor aparte (no existe en el monorepo todavía): referencia
  `Service.id` y `ServiceVariant.id` como ids opacos y copia un snapshot de nombre, variante, precio,
  tiempo y repuestos al crear la línea. El catálogo no conoce el ciclo de la orden.
- **Contrato de borrado** (`docs/issues/003`): `remove` saca de la vista viva; sin `isActive` en el
  motor.

## Specs (S1–S10)

- **S1** — Un servicio es un agregado propio del catálogo, separado de `Article`: no tiene variantes
  comerciales de artículo, ni sku, ni atributos de categoría, ni compatibilidad de artículo, ni stock.
- **S2** — Un servicio tiene `id` y `name` inmutables, como el resto del dominio: cambia construyendo
  otro. El nombre no puede estar vacío y no es único en el catálogo.
- **S3** — Un servicio se ofrece a una categoría opcional: `categoryId` es alcance, no un esquema de
  valores. No hereda ni guarda atributos de la categoría. Si nombra una categoría, aplica a esa
  categoría y su subárbol; si es `null`, aplica a todo el catálogo. Un artículo de una categoría
  descendiente recibe el servicio; uno de una hermana o ajena, no.
- **S4** — `ServiceVariant` con `id`, `name` y objetivo no vacío de pares `{ attributeId, value }`
  plegados (`foldText`) que identifica marca/modelo. Dos variantes no pueden repetir el mismo objetivo
  plegado. Si dos variantes cubren el mismo equipo gana la de más pares; empate de variantes distintas
  = `SERVICE_VARIANT_AMBIGUOUS`. Sin variantes, el servicio es general.
- **S5** — El catálogo no guarda dinero (ni precio base ni por variante ni moneda). Pricing referencia
  `serviceId` para el base y el id de variante para el precio por marca/modelo.
- **S6** — Repuestos: `spareCategoryIds` (una o más categorías, cada una aporta su subárbol) y
  `sparePartIds` (artículos extra puntuales). El host hace la unión de artículos de esas categorías más
  los ids extra y filtra por compatibilidad del artículo (`CompatibilityQueries`) y stock del
  inventario. Sin categorías ni ids = sin repuestos. Categorías/artículos se validan al escribir el
  servicio (una lectura de categorías y una de artículos). El catálogo no conoce el modelo de la orden y
  no descuenta stock.
- **S7** — `offeredTo(categoría)` devuelve los servicios cuyo `categoryId` es esa categoría, un ancestro
  de ella o `null`; la búsqueda general es por nombre con paginación por cursor.
- **S8** — Enlace con órdenes de trabajo: ids opacos `Service.id` / `ServiceVariant.id`, snapshot al
  crear la línea, sin ciclo de orden ni descuento de stock en el catálogo.
- **S9** — Puerto `ServiceRepository`; adaptadores en memoria y Postgres (schema `services`, con
  `createSchema` y `generate-sql`) con el mismo contrato.
- **S10** — Tiempo estimado opcional en catálogo: `Service.estimatedTimeMin` y
  `ServiceVariant.estimatedTimeMin` son enteros positivos si se declaran y `null` si no. La variante
  sin estimación hereda la del servicio; si ninguno declara, el efectivo es `null`. Sin defaults
  inventados.

## Modelo y API previstos

```ts
interface Service {
  id: string;
  name: string;
  categoryId: string | null;
  estimatedTimeMin: number | null; // opcional; positivo si viene
  variants: readonly ServiceVariant[];
  spareCategoryIds: readonly string[];
  sparePartIds: readonly string[];
}

interface ServiceVariant {
  id: string;
  name: string;
  target: readonly { attributeId: string; value: string }[]; // no vacío, plegado único
  estimatedTimeMin: number | null; // null = hereda servicio
}
```

- Códigos de error de dominio: `SERVICE_INVALID`, `SERVICE_VARIANT_AMBIGUOUS`.
- Códigos de aplicación: `SERVICE_NOT_FOUND`, `SERVICE_ALREADY_EXISTS` (si el alta por id explícito lo
  exige), reutilizando `CATEGORY_NOT_FOUND` y `ATTRIBUTE_NOT_FOUND` existentes.
- Regla pura de dominio `resolveServiceVariant(service, values)` (misma forma de objetivo que
  compatibilidad: todos los pares del objetivo presentes en el equipo, comparación plegada; gana más
  pares; empate = error).
- Consultas: `ServiceQueries.search`, `offeredTo`, `resolveFor` (devuelve servicio, variante o `null`,
  `estimatedTimeMin` efectivo `number | null`).

## Plan de implementación (T0–T5)

Rama: `feat/servicios-catalogo` desde `feat/jerarquia-de-categorias`. Un commit por tarea con código,
tests y docs juntos; Conventional Commits; sin push ni PR sin pedido. Cada tarea: tests en RED,
implementación, verificación focal y typecheck; no avanzar con typecheck rojo.

### T0 · Preparación

- Revisar `git status`; decidir con el dueño el commit baseline de los cambios previos (fix de borrado +
  docs) y no mezclar los untracked ajenos.
- Crear rama `feat/servicios-catalogo` desde `feat/jerarquia-de-categorias`.
- Verificar base verde en `engines/catalog`: `pnpm typecheck`, `pnpm test`, y en raíz `pnpm lint`,
  `pnpm format:check`.

### T1 · Dominio `Service` (S1, S2, S3, S4, S6, S10)

Archivos nuevos:

- `src/core/domain/service/serviceErrors.ts`: `InvalidServiceError` (`SERVICE_INVALID`) y
  `ServiceVariantAmbiguousError` (`SERVICE_VARIANT_AMBIGUOUS`), extendiendo `DomainError` con
  `readonly code` y `this.name = new.target.name`.
- `src/core/domain/service/serviceGuard.ts`: guardas de runtime estilo `categoryGuard.ts` (nulos,
  no-texto, texto vacío, enteros positivos, listas).
- `src/core/domain/service/serviceVariant.ts`: `ServiceVariant` inmutable (`id`, `name`, `target` con
  pares `{ attributeId, value }` plegados con `foldText`, `estimatedTimeMin: number | null`);
  objetivo no vacío; atributo no repetido; firma plegada única entre variantes; tiempo `null` o entero
  positivo; `resolveServiceVariant(service, values)` con especificidad y error de empate.
- `src/core/domain/service/service.ts`: `Service` inmutable (`id`, `name`, `categoryId: string | null`,
  `variants` copiadas/congeladas, `spareCategoryIds` y `sparePartIds` copiados y únicos con ids no
  vacíos, `estimatedTimeMin: number | null`); `categoryId` `null` o string no vacío; sin getters
  mutadores; copia de entrada del llamador.
- `src/core/domain/service/index.ts`; export en `src/core/domain/index.ts`.
- Tests (`test/core/domain/service/service.test.ts`, `serviceVariant.test.ts`, descripciones en
  español): validaciones y códigos, inmutabilidad frente a mutar la entrada, categoría `null`,
  objetivo plegado duplicado, categorías de repuesto/ids extra repetidos, especificidad Marca vs
  Marca+Modelo, empate ambiguo, sin variantes = general, tiempo ausente/`null` permitido y positivo
  obligatorio cuando viene.
- Verificación: `pnpm vitest run test/core/domain/service` y commit
  `feat(catalog): add service aggregate`.

### T2 · Puerto y adaptador en memoria (S9)

- `src/core/domain/service/serviceQuery.ts`: `ServiceFilter` (`text?`, `categoryIds?`,
  `includeGlobal?`, `cursor?`, `limit?`), `ServicePage` (`items`, `total`, `nextCursor`).
- `src/core/domain/service/serviceCursor.ts`: cursor `(nameFolded, id)` codificado como
  `articleCursor.ts`.
- `src/core/domain/service/serviceRepository.ts`: `findById`, `findAll`, `save`, `remove`,
  `search(filter)` con el estilo de `CategoryRepository`.
- `src/infrastructure/inMemoryServiceRepository.ts`: `Map` + índices por nombre plegado y categoría;
  búsqueda determinista por `(nameFolded, id)`; export en `src/infrastructure/index.ts`.
- Tests (`test/infrastructure/inMemoryServiceRepository.test.ts`): contrato lectura/escritura/baja,
  filtro categorías/global, cursor estable, duplicado de id.
- Verificación: `pnpm vitest run test/infrastructure/inMemoryServiceRepository.test.ts` y commit
  `feat(catalog): add service repository port`.

### T3 · Comandos y consultas (S3, S4, S6, S7, S10)

- `src/core/application/service/serviceErrors.ts`: `ServiceNotFoundError` (`SERVICE_NOT_FOUND`),
  `ServiceAlreadyExistsError` si aplica; reusar `CategoryNotFoundError` y `AttributeNotFoundError`.
- `src/core/domain/article/articleRepository.ts`: agregar
  `findByIds(ids: readonly string[]): Promise<readonly Article[]>`; implementar en
  `src/infrastructure/inMemoryArticleRepository.ts` y `src/postgres/articles/repository.ts`
  (`= ANY($1)`), y actualizar dobles de test que implementen el puerto. Dejar el typecheck verde.
- `src/core/application/service/serviceCommands.ts`: constructor
  `(serviceRepository, categoryRepository, attributeRepository, articleRepository)`; `create`,
  `update` (lo omitido conserva; listas informadas reemplazan), `remove`. Copiar entrada antes del
  primer `await`; validar `categoryId` y `spareCategoryIds` con una sola lectura de categorías
  (`findAll`, salteada si todo es `null`/vacío); resolver atributos de `variants.target` con un solo
  `findAll()` de atributos (salteado sin variantes); validar `sparePartIds` con un solo `findByIds`
  (salteado si vacío); construir el dominio antes de escribir. Sin revisión optimista.
- `src/core/application/service/serviceQueries.ts`:
  - `search({ text?, cursor?, limit? })`.
  - `offeredTo(categoryId, { cursor?, limit? })`: leer categorías una vez (`findAll` + helper puro de
    ancestros), validar que la categoría existe (`CategoryNotFoundError`), buscar con
    `categoryIds = [categoría, ...ancestros]` + `includeGlobal: true`.
  - `resolveFor(serviceId, values)`: `findById`, `resolveServiceVariant`, devolver servicio, variante
    ganadora o `null`, y `estimatedTimeMin` efectivo `number | null`
    (`variante?.estimatedTimeMin ?? servicio.estimatedTimeMin ?? null`). Si el servicio no existe,
    `ServiceNotFoundError`.
  - Nota: las queries no expanden `spareCategoryIds`; el host usa `ArticleQueries` por subárbol +
    `CompatibilityQueries` + inventario.
- Barrels `application/service/index.ts`, `application/index.ts`, `src/index.ts`.
- Tests (`serviceCommands.test.ts`, `serviceQueries.test.ts`): altas/ediciones/bajas, categoría
  objetivo o de repuesto inexistente, atributo inexistente, artículo extra inexistente, una sola
  lectura de categorías/atributos/artículos, ofrecido a categoría propia/descendiente/ancestro/global
  y no a hermana, `resolveFor` con especificidad, empate ambiguo, herencia de tiempo y `null` cuando
  ninguno declara; tests de `findByIds`.
- Verificación: `pnpm vitest run test/core/application/service test/infrastructure` + `pnpm typecheck` y
  commit `feat(catalog): add service commands and queries`.

### T4 · Postgres (S9)

- `scripts/generate-sql.mjs`: sumar `services` a `DOMAINS`.
- `src/postgres/schemas/services/tables.sql` e `indexes.sql`: tablas `services` (`id`, `name`,
  `name_folded`, `category_id` nullable, `estimated_time_min` nullable con check `> 0` si no es null),
  `service_variants` (`id`, `service_id` FK `on delete cascade`, `name`, `estimated_time_min`
  nullable), `service_variant_targets` (`service_variant_id`, `attribute_id`, `value`,
  `value_folded`), `service_spare_categories` (`service_id`, `category_id`, `position`),
  `service_spare_parts` (`service_id`, `article_id`, `position`). Índices por `name_folded`/`id`,
  `category_id` y FKs hijas.
- `src/postgres/schemas/index.ts`: `catalogDomains`, `CatalogSchemas`, `catalogSchemasOf`; regenerar
  `src/postgres/schemas/sql.generated.ts` con `pnpm generate:sql` (nunca a mano).
- `src/postgres/services/{repository.ts,queries.ts,index.ts}`: repositorio con escritura/lectura del
  agregado con joins y snapshot, reemplazo de hijos en transacción; búsqueda por nombre plegado,
  categorías/global y cursor; mapeo con `groupRows` y errores compartidos. Export en `postgres/index.ts`.
- `src/postgres/catalog.ts`: getter `services()`; `src/postgres/postgres.ts`: static
  `Postgres.services`.
- Tests a actualizar/crear:
  - `tests/integration/postgresServiceRepository.test.ts`,
    `tests/integration/postgresServiceSearchParity.test.ts`.
  - `tests/integration/postgresHarness.ts` (puerto `services`),
    `tests/integration/postgresSession.test.ts`.
  - `tests/integration/postgresSchemas.test.ts` (lista exacta de 5 schemas y mapa de tablas:
    `tablesByDomain`, schema list, table map).
  - `test/postgres/generatedSql.test.ts` (claves exactas de `generatedScripts`).
  - `test/postgres/generatedSqlCheck.test.ts` (`SOURCES` con `schemas/services/*.sql`).
- Verificación: `pnpm generate:sql`, tests de integración focales, luego `pnpm test` completo de
  catalog (con Postgres local) y commit `feat(catalog): persist services in postgres`.

### T5 · README, contrato y cierre (S1–S10)

- `README.md`: Modelo (`Service`, `ServiceVariant`, alcance por subárbol/`null`, especificidad, empate
  ambiguo, `spareCategoryIds`/`sparePartIds`, `estimatedTimeMin` opcional con herencia), Usage,
  Persistence (`ServiceRepository`, `ArticleRepository.findByIds`), PostgreSQL (schema `services`, 5
  schemas), Application (`ServiceCommands`, `ServiceQueries.search/offeredTo/resolveFor`), Queries
  (cursor), Errors (`SERVICE_INVALID`, `SERVICE_NOT_FOUND`, `SERVICE_VARIANT_AMBIGUOUS`), Pending; y
  nota de contrato con pricing y órdenes de trabajo.
- `odd/tasks/servicios.md`: anotar SHA de T1–T5 en `## Tasks` y evidencia de verificación en `## Log`;
  `odd/tasks/v2-gaps.md` ya apunta al plan.
- Gates finales en la raíz (`engines/`): `pnpm check` (build + typecheck + test de todos los motores),
  `pnpm lint`, `pnpm format:check`. Correr prettier por archivo si hace falta.
- Commit de cierre `docs(catalog): document services` (o incluir docs en T5 según práctica del repo).

## Contrato con otros motores

- **Pricing / facturación** (fuera de este plan; `engines/pricing` y `engines/billing` en trabajo
  paralelo): precio base por `serviceId`, precio de variante por id de variante. El catálogo define
  variantes (objetivo Marca/Modelo) y tiempo; no guarda dinero.
- **Órdenes de trabajo** (motor aparte, a planificar): referencia `Service.id` y
  `ServiceVariant.id` como ids opacos; copia snapshot de la línea (nombre, variante, precio de pricing,
  tiempo, repuestos elegidos) al crearla; cambios posteriores del catálogo no reescriben órdenes vivas.
  Coordina con inventario el descuento de stock de los repuestos usados.
- **Inventario**: dueño del stock; el catálogo solo conoce artículos/ids.
- **Host / pantalla de orden**: resuelve `offeredTo` con la categoría del equipo; expande
  `spareCategoryIds` (subárboles) + `sparePartIds`, filtra por `CompatibilityQueries` para el modelo e
  inventario para stock; puede agregar repuestos ad hoc por contratiempo; pide el descuento al aplicar
  el servicio.

## Riesgos, límites y pendientes

- `ArticleRepository.findByIds` es un cambio aditivo al puerto compartido: actualizar todos los
  adaptadores y dobles; typecheck verde al cerrar T3.
- T4 toca tests que fijan número exacto de schemas/tablas y la lista de SQL generado: actualizarlos
  juntos; `services` es sufijo más corto que `compatibilities`, no cambia `MAX_CATALOG_NAME_LENGTH`.
- Los tests de integración requieren Postgres local (`CATALOG_PG_URL` o fallback 5432).
- Vocabulario canónico de Marca/Modelo (v2-gaps S3/T4) queda pendiente: los valores de variantes son
  texto libre validado solo contra atributos existentes.
- Baja lógica y `company_id` (v2-gaps S5/T5 y S6/T2) no entran acá; si servicios se implementa antes,
  esas tareas lo migran.
- No implementar precios, facturación, órdenes de trabajo ni descuento de stock en este plan.
- No tocar los untracked de trabajo paralelo listados arriba.

## Definición de hecho

- T1–T5 implementados en la rama `feat/servicios-catalogo`, un commit por tarea, con specs S1–S10
  cubiertas por tests (dominio, aplicación, contrato en memoria, integración Postgres y paridad).
- `pnpm check`, `pnpm lint` y `pnpm format:check` verdes en la raíz.
- README actualizado y `servicios.md` con SHAs/evidencia; sin push ni PR sin pedido del dueño.

## Log de referencia

Las decisiones verbatim del dueño y sus respuestas están en `engines/catalog/odd/tasks/servicios.md`,
sección `## Log` (L1–L11); este plan las resume en «Decisiones cerradas del dueño».
