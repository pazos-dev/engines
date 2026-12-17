# Servicios en el catálogo

Motor de catálogo. Agrega `Service`: el servicio de reparación como agregado propio del catálogo, con
identidad y nombre, ofrecido a una categoría y su subárbol, con variaciones opcionales por marca o
modelo y repuestos sugeridos. No tiene los atributos de la categoría ni valores propios, no tiene sku
de artículo, no participa de la compatibilidad de artículos y no conoce stock ni dinero. El precio
base y el precio por variante son de facturación.

El servicio se enlaza con el motor de órdenes de trabajo (otro motor, fuera de este plan): la orden
referencia `Service.id` y `ServiceVariant.id` como ids opacos y copia un snapshot al crear la línea;
los repuestos que se descuentan los elige la orden y los descuenta inventario.

Estado: **implementado en la rama `feat/servicios-catalogo`; ver `## Tasks` con los commits de
cada tarea y `## Log` con la evidencia de verificación.**

## Specs

- **S1** — Un servicio es un agregado propio del catálogo, separado de `Article`: no tiene variantes
  comerciales de artículo, ni sku, ni atributos de categoría, ni compatibilidad de artículo, ni stock.
- **S2** — Un servicio tiene `id` y `name` inmutables, como el resto del dominio: cambia construyendo
  otro. El nombre no puede estar vacío y no es único en el catálogo.
- **S3** — Un servicio se ofrece a una categoría opcional: `categoryId` es alcance, no un esquema de
  valores. El servicio no hereda ni guarda los atributos de la categoría. Si `categoryId` nombra una
  categoría, aplica a esa categoría y a todo su subárbol; si es `null`, aplica a todo el catálogo. Un
  artículo de una categoría descendiente recibe el servicio; uno de una categoría hermana o ajena, no.
- **S4** — Un servicio puede declarar variaciones por modelo: `ServiceVariant` con `id`, `name` y un
  objetivo de pares `{ attributeId, value }` que identifica la marca o el modelo del equipo (por
  ejemplo `Marca=Samsung`, o `Marca=Samsung` + `Modelo=A02`). El objetivo usa atributos del catálogo;
  dos variantes no pueden repetir el mismo objetivo plegado. Si dos variantes cubren al mismo equipo
  (por ejemplo una por marca y otra por marca y modelo), gana la más específica —el objetivo con más
  pares—, como la regla de especificidad de compatibilidad. Si dos variantes distintas empatan en
  especificidad cubriendo el mismo equipo, la resolución es ambigua y falla con
  `SERVICE_VARIANT_AMBIGUOUS` en vez de elegir una. Sin variantes el servicio es general; cada
  variante tiene identidad propia para que facturación le ponga precio.
- **S5** — El catálogo no guarda dinero: ni precio base, ni precio por variante, ni moneda.
  Facturación es la dueña de los precios y referencia el `serviceId` para el precio base y el id de la
  variante para el precio por marca o modelo.
- **S6** — Un servicio declara los repuestos que puede llevar de dos formas combinables:
  `spareCategoryIds` (una o más categorías de repuesto, opcionales; cada una aporta su subárbol como
  candidatos) y `sparePartIds` (artículos puntuales opcionales para repuestos que no encajan en esa
  categoría). La lista candidata del host es la unión de los artículos de esas categorías (subárbol)
  más los ids extra; el host la filtra por compatibilidad del artículo (`CompatibilityQueries`) con el
  modelo del equipo y por stock del inventario. Sin categorías ni ids el servicio no lleva repuestos
  (por ejemplo un desbloqueo). Las categorías y los artículos se validan contra el catálogo al escribir
  el servicio, con una lectura de categorías y una de artículos; el catálogo no conoce el modelo de la
  orden y no descuenta stock.
- **S7** — Los servicios ofrecidos a una categoría o a un artículo se consultan resolviendo el alcance
  de subárbol: se listan los servicios cuyo `categoryId` es la categoría consultada, un ancestro de
  ella, o `null` (todo el catálogo). La búsqueda general es por nombre con paginación por cursor.
- **S8** — Enlace con órdenes de trabajo: el motor de órdenes de trabajo referencia `Service.id` y
  `ServiceVariant.id` como ids opacos y toma un snapshot de los datos del servicio y la variante al
  crear la línea de la orden, de modo que un cambio posterior en el catálogo no reescribe órdenes
  vivas. El catálogo no conoce el ciclo de la orden, no elige los repuestos usados y no descuenta
  stock.
- **S9** — El servicio se persiste por su propio puerto `ServiceRepository`; los adaptadores en
  memoria y Postgres (schema `services`, con `createSchema` y `generate-sql`) cumplen el mismo
  contrato.
- **S10** — El tiempo estimado es opcional y vive en el catálogo: `Service.estimatedTimeMin` y
  `ServiceVariant.estimatedTimeMin` son enteros positivos cuando se declaran y `null` (u omitidos)
  cuando no hay estimación. La variante sin estimación hereda la del servicio; si ninguno declara, el
  tiempo efectivo es `null`. El catálogo no aplica defaults inventados.
- **S11** — Persistencia e idempotencia de servicios como en artículo: el almacén guarda una revisión
  por servicio (`insert` en revisión 1, cada `update` guarda la siguiente y exige la revisión
  esperada). El alta con id explícito es idempotente por contenido: un reintento idéntico devuelve lo
  guardado sin escribir y solo un contenido distinto es `SERVICE_ALREADY_EXISTS`. Un reintento de la
  misma actualización no es conflicto: con la revisión vencida se reconoce por contenido y devuelve lo
  guardado sin escribir; una actualización distinta con revisión vencida es `SERVICE_STALE`.
- **S12** — Revisión pragmática: los puertos y los contratos de lectura (filtro, página, cursor) viven
  en `application`, no en `domain`; las reglas de negocio con nombre y las guardas se reutilizan sin
  duplicar predicados; la solución es la más chica y los comentarios solo explican lo que el código no
  dice. Los comandos (`create`, `update`, `remove`) y las consultas (`search`, `offeredTo`,
  `resolveFor`) quedan completos y revisados.
- **S13** — Herramientas de prueba: benchmark del motor de servicios que comprueba idempotencia,
  concurrencia y carga contra adaptadores en memoria y Postgres, con generador de datos coherentes; y
  UI local básica para ingresar, borrar y aplicar comandos de servicio y sembrar la cantidad y el tipo
  de datos que se elija, mostrando qué devuelve el motor (resultado o error con su código), con
  backend en memoria o en base de datos.
- **S14** — Aislamiento por compañía: `Service` y sus tablas (`services`, `service_variants`,
  `service_variant_targets`, `service_spare_categories`, `service_spare_parts`) llevan `company_id`,
  claves compuestas y únicos por compañía, con RLS forzada; la compañía es alcance de la instancia
  (`Catalog`/`Postgres`/sesión/adaptadores en memoria) y no viaja en puertos, comandos ni DTOs (S6/T2
  de `v2-gaps.md`).

## Tasks

- **T1** · S1, S2, S3, S4, S6, S10 · inline · `feat(catalog): add service aggregate` — dominio
  `Service`, `ServiceVariant` con objetivo de pares Marca/Modelo, `spareCategoryIds`, `sparePartIds` y
  `estimatedTimeMin`, errores nombrados y tests de validación e inmutabilidad — commit `8a4fe35`.
- **T2** · S9 · inline · `feat(catalog): add service repository port` — puerto `ServiceRepository` y
  adaptador en memoria con tests de contrato — commit `f0f8573`.
- **T3** · S3, S4, S6, S7, S10 · inline · `feat(catalog): add service commands and queries` —
  `ServiceCommands` (`create`/`update`/`remove`, resolviendo atributos, categorías de repuesto y
  artículos extra contra el catálogo) y `ServiceQueries` (búsqueda por nombre y servicios por
  categoría con subárbol); tests — commit `49ec2da`.
- **T4** · S9 · inline · `feat(catalog): persist services in postgres` — schema `services` (servicio,
  variantes con su objetivo, categorías de repuesto y repuestos extra), `createSchema`, SQL generado y
  adaptador Postgres; tests de integración y paridad — commit `afe842d`.
- **T5** · S1–S10 · inline · `docs(catalog): document services and work-order contract` — README
  (modelo, puertos, esquema, consultas, errores) y la nota de contrato con órdenes de trabajo y
  facturación (ids opacos y snapshot); verificación de gates — commit `2619a9b`.
- **T6** · S11, S12 · inline · `refactor(catalog): apply pragmatic engineering to services` y
  `feat(catalog): add service revision and idempotent writes` — capas, reglas/guardas, optimización,
  persistencia con revisión, idempotencia de comandos, comentarios y docs actualizados — commits
  `3aff78a` (T6a), `2a50972` (T6b), `8f37134` (fix de lint) y el commit de cierre
  `docs(catalog): document service revision and idempotency`.
- **T7** · S13 · inline · `feat(catalog): add services benchmark with coherent data` y
  `feat(catalog): add local services playground UI` — `bench/` con generador compartido, escenarios de
  idempotencia/concurrencia/carga y reporte; `ui/` con servidor local, API y pantalla para comandos,
  consultas y siembra — commits `facaefd` (T7a), `bec75a4` (T7b) y `docs(catalog): document services
  bench and local UI`.
- **T8** · S14 · inline · `feat(catalog): add company scope to catalog session and schema`,
  `feat(catalog): filter every postgres adapter by company`,
  `feat(catalog): scope benchmark and playground UI by company` y
  `test(catalog): cover multi-company isolation across adapters` — multiempresa por `company_id` en las
  14 tablas con RLS forzada (S6/T2 de `v2-gaps.md`), alcance de instancia en
  `Catalog`/`Postgres`/sesión/adaptadores en memoria, suites de aislamiento/RLS y bench/UI con
  `--company` — commits `f813956` (A1), `ac805fc` (A2), `17793ba` (C2) y `039af77` (C1).

## Plan de implementación

Rama: `feat/servicios-catalogo` desde `feat/jerarquia-de-categorias` (la rama actual todavía no está
mergeada). Un commit por tarea, con código, tests y docs juntos, y el SHA anotado en `## Tasks`.
Orden causal: T1 → T2 → T3 → T4 → T5. Cada tarea arranca con los tests en RED, corre sus tests
focales y no avanza si el typecheck falla.

### T1 · Dominio `Service` (S1, S2, S3, S4, S6, S10)

- `src/core/domain/service/serviceErrors.ts`: `InvalidServiceError` (`SERVICE_INVALID`) y
  `ServiceVariantAmbiguousError` (`SERVICE_VARIANT_AMBIGUOUS`) sobre `DomainError`.
- `src/core/domain/service/serviceGuard.ts`: guardas de runtime (nulos, no-texto, texto vacío,
  enteros positivos, listas) con el estilo de `categoryGuard.ts`.
- `src/core/domain/service/serviceVariant.ts`: `ServiceVariant` inmutable (`id`, `name`, `target` de
  pares `{ attributeId, value }` plegados con `foldText`, `estimatedTimeMin: number | null`); objetivo
  no vacío, atributo no repetido en el objetivo, firma plegada única entre variantes, y regla pura
  `resolveServiceVariant(service, values)` (todos los pares del objetivo están en el equipo; gana el
  objetivo con más pares; empate de variantes distintas es `SERVICE_VARIANT_AMBIGUOUS`).
- `src/core/domain/service/service.ts`: `Service` inmutable (`id`, `name`, `categoryId: string | null`,
  `variants` copiadas y congeladas, `spareCategoryIds` y `sparePartIds` copiados y únicos,
  `estimatedTimeMin: number | null` opcional —entero positivo si viene, `null` si no declara—); sin
  getters mutadores. `src/core/domain/service/index.ts` y export en `src/core/domain/index.ts`.
- Tests: `test/core/domain/service/service.test.ts` y `serviceVariant.test.ts` — validaciones y
  códigos, inmutabilidad frente a mutar la entrada, categoría `null`, objetivo plegado duplicado,
  categorías de repuesto e ids extra repetidos, especificidad Marca vs Marca+Modelo, empate ambiguo,
  sin variantes = general, tiempo ausente/`null` permitido y positivo obligatorio cuando viene.
- Verificación: `pnpm vitest run test/core/domain/service` y commit.

### T2 · Puerto y adaptador en memoria (S9)

- `src/core/domain/service/serviceQuery.ts` (`ServiceFilter` con `text?`, `categoryIds?`,
  `includeGlobal?`, `cursor?`, `limit?`; `ServicePage` con `items`, `total`, `nextCursor`) y
  `serviceCursor.ts` (cursor `(nameFolded, id)` codificado como en `articleCursor.ts`).
- `src/core/domain/service/serviceRepository.ts`: `findById`, `findAll`, `save`, `remove`,
  `search(filter)` con el mismo estilo que `CategoryRepository`.
- `src/infrastructure/inMemoryServiceRepository.ts`: `Map` + índices por nombre plegado y categoría;
  búsqueda determinista y cursor; export en `src/infrastructure/index.ts`.
- Tests: `test/infrastructure/inMemoryServiceRepository.test.ts` — contrato de lectura/escritura/baja,
  filtro por categorías y global, cursor estable, duplicado de id.
- Verificación: `pnpm vitest run test/infrastructure/inMemoryServiceRepository.test.ts` y commit.

### T3 · Comandos y consultas (S3, S4, S6, S7, S10)

- `src/core/application/service/serviceErrors.ts`: `ServiceNotFoundError` (`SERVICE_NOT_FOUND`) y
  `ServiceAlreadyExistsError` si el alta con id explícito lo exige, reusando `CategoryNotFoundError` y
  `AttributeNotFoundError` existentes.
- `src/core/domain/article/articleRepository.ts`: sumar `findByIds(ids): Promise<readonly Article[]>`
  (una lectura batch) e implementarlo en `InMemoryArticleRepository` y `PostgresArticleRepository`
  (`= ANY($1)`); actualizar dobles de test que implementen el puerto. Sirve para validar
  `sparePartIds` en una sola lectura y deja el typecheck verde al cerrar T3.
- `src/core/application/service/serviceCommands.ts`: constructor
  `(serviceRepository, categoryRepository, attributeRepository, articleRepository)`; `create`,
  `update` (lo omitido conserva; listas informadas reemplazan), `remove`. Copia la entrada antes del
  primer `await`; valida categoría objetivo y `spareCategoryIds` con una sola lectura de categorías
  (`findAll`, salteada si todo es `null`/vacío); resuelve atributos del objetivo con un solo `findAll()`
  (salteado sin variantes) y `sparePartIds` con un solo `findByIds` (salteado si vacío); construye el
  dominio antes de escribir. Sin revisión optimista (como categoría).
- `src/core/application/service/serviceQueries.ts`: `search({ text?, cursor?, limit? })`;
  `offeredTo(categoryId, { cursor?, limit? })` que lee las categorías una vez (`findAll` + helper puro
  de ancestros), valida la existencia y busca con `categoryIds = [categoría, ...ancestros]` +
  `includeGlobal: true`; `resolveFor(serviceId, values)` que devuelve servicio, variante ganadora o
  `null` y `estimatedTimeMin` efectivo (`number | null`: `variante?.estimatedTimeMin ??
  servicio.estimatedTimeMin ?? null`).
  Barrels `application/service/index.ts`, `application/index.ts`, `src/index.ts`.
- Tests: `serviceCommands.test.ts` y `serviceQueries.test.ts` — altas/ediciones/bajas, categoría
  objetivo o de repuesto inexistente, atributo inexistente, artículo extra inexistente, una sola
  lectura de categorías/atributos/artículos, ofrecido a categoría propia/descendiente/ancestro/global
  y no a hermana, `resolveFor` con especificidad, empate ambiguo, herencia de tiempo y `null` cuando
  ninguno declara. Tests de `findByIds` en repositorios de artículo.
- Verificación: `pnpm vitest run test/core/application/service test/infrastructure` y commit.

### T4 · Postgres (S9)

- `scripts/generate-sql.mjs`: sumar `services` a `DOMAINS`.
- `src/postgres/schemas/services/tables.sql` e `indexes.sql`: `services` (`id`, `name`,
  `name_folded`, `category_id` nullable, `estimated_time_min` entero positivo), `service_variants`
  (`id`, `service_id` con `on delete cascade`, `name`, `estimated_time_min` nullable),
  `service_variant_targets` (`service_variant_id`, `attribute_id`, `value`, `value_folded`),
  `service_spare_categories` (`service_id`, `category_id`, `position`),
  `service_spare_parts` (`service_id`, `article_id`, `position`). Índices por `name_folded`/`id`,
  `category_id` y claves foráneas hijas. `src/postgres/schemas/index.ts`: `catalogDomains`,
  `CatalogSchemas`, `catalogSchemasOf`; regenerar `sql.generated.ts` con `pnpm generate:sql`.
- `src/postgres/services/repository.ts` (escritura y lectura del agregado con joins y snapshot;
  reemplaza hijos en transacción) y `queries.ts` (búsqueda por nombre plegado, categorías/global y
  cursor; mapeo de filas con `groupRows` y errores compartidos). Export en `index.ts` y barrel
  `postgres/index.ts`.
- `src/postgres/catalog.ts` y `postgres.ts`: getter `services()` y static `Postgres.services`.
- Tests: `tests/integration/postgresServiceRepository.test.ts`,
  `postgresServiceSearchParity.test.ts`; actualizar `postgresHarness.ts`, `postgresSession.test.ts`,
  `postgresSchemas.test.ts` (lista exacta de 5 schemas y mapa de tablas),
  `test/postgres/generatedSql.test.ts` y `generatedSqlCheck.test.ts` (`SOURCES` con
  `schemas/services/*.sql`).
- Verificación: `pnpm generate:sql`, tests de integración focales, luego `pnpm test` completo de
  catalog y commit.

### T5 · README, contrato y cierre (S1–S10)

- `README.md`: Modelo (`Service`, `ServiceVariant`, alcance por subárbol/`null`, especificidad,
  repuestos sugeridos, `estimatedTimeMin`), Usage, Persistence (puerto `ServiceRepository` y
  `ArticleRepository.findByIds`), PostgreSQL (schema `services`, 5 schemas), Application
  (`ServiceCommands`, `ServiceQueries.search/offeredTo/resolveFor`), Queries (cursor), Errors
  (`SERVICE_INVALID`, `SERVICE_NOT_FOUND`, `SERVICE_VARIANT_AMBIGUOUS`), Pending; y la nota de
  contrato con facturación (`serviceId`/variante; el catálogo define variantes y tiempo, pricing pone
  el precio) y órdenes de trabajo (ids opacos + snapshot; el host expande `spareCategoryIds` + ids
  extra, filtra por compatibilidad del modelo e inventario; el catálogo no descuenta).
- `odd/tasks/servicios.md`: anotar SHA de cada tarea en `## Tasks` y la evidencia de verificación en
  `## Log`; `v2-gaps.md` ya apunta al plan.
- Gates finales en la raíz: `pnpm check`, `pnpm lint`, `pnpm format:check`, y commit de cierre.

## Enlace con otros motores

- **Órdenes de trabajo.** Motor aparte, todavía no existe en este monorepo: se planifica por separado
  con `Service` y `ServiceVariant` como ids opacos, snapshot de la línea y coordinación de la selección
  de repuestos y del descuento contra inventario. Este plan deja fijado solo el lado del catálogo.
- **Facturación.** Precios base y por variante referenciando `Service.id` y `ServiceVariant.id`; el
  catálogo no guarda dinero.
- **Inventario.** El stock es del inventario; el catálogo solo conoce los artículos que pueden
  sugerirse como repuesto.

## Pendiente de decisión

- **Vocabulario canónico.** Los valores de `Marca`/`Modelo` de las variantes son texto libre hasta que
  aterrice el vocabulario canónico de `v2-gaps.md` (S3/T4); sin él un typo deja una variante que nunca
  coincide.
- **Baja lógica.** Sigue el plan de `v2-gaps.md` (S5/T5). El aislamiento por compañía ya está
  implementado para todo el catálogo incluido `Service` (S6/T2 de `v2-gaps.md`; ver S14/T8 y L20).

## Log

L1. Pedido del dueño: "plan de precios no le corresponde a catalogo eso es una enteidad propia aparte
posiblemente a facturas. arregla lo del borrado. y vamos a planificar para agregar servicios al
catalogo"

L2. Decisiones del dueño: modelo «Agregado propio Service (recomendado)»; datos propios del primer
corte «Categoría del catálogo»; conexión con el modelo del equipo «Facturación: serviceId + modelo
(recomendado)». La lectura de «Categoría del catálogo» como herencia de atributos quedó superada por
L3.

L3. Corrección del dueño: "pera vamos a planear bien servicio serivicio no tiene que tener los
atributos de categoria. mas bien el servicio se le brinda a lo relacionado con esa categoria te
explico mas o menos para que entandas un servicio peude ser cambio de pantalla y s ele brinda el
cambio de pantalla a los disposistivos y puede tener variaciones por modelo ejemplo puede ser un
servicio reparacion en placa base pero tener un precio para cada marca o por modelos. pero tambien
puede ser cambio de pin de carga que se le da a todo loq ue tenga carga y tambien tienes que poder
seleccionar articulos de repuestos para descontar. cuando se realizan algunos servicios o que se
precentan contratiempos y hay que anadir pero otros no como puede ser un desbloqueo. y deben de ir
enlazados al motor de ordenes de trabajo que aplica los servicio"

L4. Decisiones del dueño (respuestas): alcance «Una categoría y su subárbol»; variaciones «Variantes
del servicio por atributos»; repuestos «Sugeridos en el servicio, eligen en la orden»; enlace «Catálogo
+ contrato para órdenes».

L5. Aclaración del dueño: "si y cambio de pantalla solo debe de mostrrar las pantalla del modelo en
que se va a trabajar o ya eso es tarea del host creoq ue es tarea dle host. ahora hazme un diagrama
del plan". Decidido: filtrar los repuestos sugeridos por el modelo del equipo (por ejemplo, mostrar
solo las pantallas del modelo) es tarea del host, no del catálogo.

L6. Pedido del dueño: "vale vamos hacer el plan de implementacion"

L7. Decisiones del dueño (respuestas): variantes solapadas «Gana la más específica (recomendado)»;
categoría «Opcional: sin categoría = todo el catálogo»; tiempo estimado «En el catálogo: servicio y
variante (recomendado)».

L8. Corrección del dueño: "no lo considerro mi consideracion porque es que servicios que por ejemplo
cambiod e pantalla seleccionar categoria pantalla y de esa forma es mas facil filtrar que sean los
item que lleva el servicio o con esta forma tambien se peude hacer. el servicio debe tener una forma
y tambien por modelos. bno se si con esta manera esta plasmado" y aclaración: "marca modelo es para
tener la opcion de colocar precios especificos para una parca modelo enc uestion aunque no se si eso
debe de ir par apricing. pero tambien esta el tema de por ejemplo de reparion en placa debe de tener
precios por modelos y ademas tener respuestos que puede ser no tengan que ver con la categoria. lo de
precio se peude manejar en presing pe lo otro?"

L9. Decisiones del dueño (respuestas): repuestos «Categoría de repuesto» y «Categorías de repuesto +
ids extra» (candidatos por `spareCategoryIds` con subárbol + `sparePartIds` extra; el host filtra por
compatibilidad e inventario); variantes «Variante en catálogo, precio en pricing» (el catálogo define
objetivo Marca/Modelo y tiempo; pricing pone el precio por id de variante).

L10. Pedido del dueño: "si solo que tiempo no es obligatorio. prepara el plan completo en un .md
para hacerlo en una nueva szesion"

L11. Decisión del dueño: el tiempo estimado no es obligatorio: `Service.estimatedTimeMin` y
`ServiceVariant.estimatedTimeMin` son opcionales (`number | null`, entero positivo si se declara); la
variante sin tiempo hereda la del servicio y, si ninguno declara, el tiempo efectivo es `null`. Sin
defaults inventados.

L12. Preparación y baseline (T0): en `feat/jerarquia-de-categorias` se commiteó aparte el fix de
borrado previo (`65bd8ce fix(catalog): remove compatibility statements when deleting article`) y se
creó la rama `feat/servicios-catalogo` desde ahí. Base verde confirmada: `pnpm typecheck`, `pnpm test`
(47 archivos, 665 tests), `pnpm lint`, `pnpm format:check`. Los untracked de trabajo paralelo
(`engines/billing`, `pricing`, `party`, `treasury`, `valuation`, `warranty`, `workorder`, docs de la
raíz) no se tocaron.

L13. T1–T5 implementados en `feat/servicios-catalogo`, un commit por tarea: `8a4fe35` T1 dominio
(`Service`, `ServiceVariant`, `resolveServiceVariant`, 44 tests nuevos), `f0f8573` T2 puerto
`ServiceRepository` + cursor + `InMemoryServiceRepository` (73 tests de servicio), `49ec2da` T3
`ServiceCommands`/`ServiceQueries`/`ArticleRepository.findByIds` (48 tests nuevos de servicio; dobles
de artículo actualizados; integración de artículo 36 tests), `afe842d` T4 Postgres (schema `services`
con 5 tablas, adaptador, SQL generado, paridad y arreglo de tests de esquemas; suite completa del
catálogo 55 archivos / 814 tests verde) y el commit de cierre `2619a9b docs(catalog): document
services and work-order contract` (README + `servicios.md` + plan + `v2-gaps.md`). Verificaciones por
tarea: tests focales verdes, `pnpm typecheck` verde y
`prettier --check` sobre lo tocado en cada una. `pnpm check` de la raíz y `pnpm format:check`
verdes; `pnpm lint` encontró un error `unicorn/no-array-sort` en `serviceVariant.ts` (T1), corregido
a `toSorted()` en `9b06a58 fix(catalog): sort variant signature without mutating` (tests focales 206,
typecheck y lint verdes después). Gates finales de la raíz en L14.

L14. Cierre (T5): gates de la raíz — `pnpm check` (build + typecheck + test de todos los motores,
catálogo 55 archivos / 814 tests), `pnpm lint` y `pnpm format:check`; el único error de lint de la
rama quedó corregido en `9b06a58` y los tres gates vuelven a correr verdes sobre el árbol final.
`README.md` documenta modelo,
uso, persistencia, PostgreSQL (quinto schema `services`, `Catalog.services()`/`Postgres.services`),
aplicación, consultas, errores, contrato con pricing/órdenes de trabajo/inventario/host y pendientes.
Nota de revisión: el diff acumulado de la rama supera el slice de ~400 líneas (histórico de
`feat/jerarquia-de-categorias` + baseline + T1–T5 + docs); sin push ni PR, la partición de entrega se
decide al publicar.

L15. Revisión del dueño (verbatim): "aver usa las skill de pragmatig progrmaing que ko la usas te
metiiste comand y query en domain no paalicastw rule ni guar y no optimizaste. no veo persistencia ni
idempocia revisa el codigo demaciados cometarios y loa comando solonesta create ko hay los demas
comandos y reviaa las query tmabien". Decidido: T6 aplica la skill `pragmatic-engineering` sobre
servicios — mueve puerto, filtro, página y cursor a `application/service` (el dominio queda puro),
agrega `serviceRules.ts` y hace que las guardas y el agregado la reutilicen, optimiza (objetivo
plegado precalculado en `ServiceVariant`, índices en memoria por nombre plegado y categoría,
validación de categoría con `findById` cuando no hay categorías de repuesto), implementa persistencia
con revisión e idempotencia como artículo (`SERVICE_STALE`, alta idempotente por contenido, reintento
de actualización reconocido por contenido), recorta comentarios y revisa comandos y consultas. Esta
corrección reemplaza la nota del plan «Sin revisión optimista (como categoría)».

L16. T6 implementado y verificado: `3aff78a refactor(catalog): apply pragmatic engineering to services`
(T6a: puerto/filtro/página/cursor movidos a `application/service`; `serviceRules.ts` reutilizado por
`serviceGuard.ts`, `Service`, `ServiceVariant` y las consultas; objetivo plegado y firma precalculados
en `ServiceVariant` con `matches`; `InMemoryServiceRepository` con clave plegada guardada e índice por
categoría; `ServiceCommands` valida categoría con `findById` cuando no hay repuestos; comentarios
recortados; 218 tests unitarios y 23 de integración verdes). `2a50972 feat(catalog): add service
revision and idempotent writes` (T6b: puerto `ServiceRepository` con `ServiceState`, `stateOf`,
`insert`, `update(service, expectedRevision)` y sin `save`; `ServiceStaleError` `SERVICE_STALE`; alta
idempotente por contenido y reintento de actualización reconocido por contenido en
`serviceIdempotency.ts`; adaptadores en memoria y Postgres con revisión y compare-and-swap; columna
`revision integer not null` en `services` y SQL regenerado; 241 unitarios, 45 de integración y suite
completa del catálogo 57 archivos / 853 tests verdes). `8f37134 fix(catalog): satisfy lint in service
domain and idempotency tests` corrige dos hallazgos de oxlint (`consistent-type-imports` en
`service.ts` y `no-shadow` en `serviceIdempotency.test.ts`) tras los cuales `pnpm lint` queda en 0
errores, con tests focales (125) y typecheck verdes. Gates de la raíz sobre el árbol final: `pnpm
check` verde (57 archivos / 853 tests en catálogo y el resto de los motores), `pnpm lint` verde y
`pnpm format:check` verde. `README.md` actualizado con revisión, idempotencia, `SERVICE_STALE`,
validación de categorías y compare-and-swap de Postgres.

L17. Pedido del dueño (verbatim): "vale ahora un benchmar apra comprobar la idempotencia
concurrencia y prueba de carga en el.motor. vas hacer una ui basica tambien para comprobar eso ene l
lotor uno.podwr ingresarle ingresar borrwr y palicar los.comando par aver coomo se comporta ynque
debuelbe. si quieres puedes usar una libretia basica que no pese mucho y ya tenga los conentes
echos. y que poder hacer un boton para ingresar la cnaridad de datos del.tipo uqe uno quiera par
ahacer las pruebas. ya sea en una bd o no entiendes? creo que la libreria uqe es para ingresar
datos ya la tienes que es para ponerle dwros con coherencia". Decidido: T7 agrega `engines/catalog/bench`
(benchmark de idempotencia, concurrencia y carga sobre servicios, con generador propio de datos
coherentes —no hay faker instalado; se sigue el patrón del bench de inventory— y targets memoria y
Postgres) y `engines/catalog/ui` (servidor local sin dependencias nuevas, API JSON sobre el motor,
siembra de N datos del tipo elegido, comandos crear/actualizar/borrar y consultas con respuesta o
error visible, backend memoria o Postgres).

L18. T7 implementado y verificado: `facaefd feat(catalog): add services benchmark with coherent data`
(`engines/catalog/bench/`, script `pnpm bench`): generador compartido de datos coherentes
(`bench/src/dataset.mjs`, determinístico con seed, reutilizado por la UI; sin faker instalado en el
repo, se siguió el patrón del bench de inventory), targets memoria y Postgres, asserts de idempotencia
(alta idempotente, conflicto de contenido `SERVICE_ALREADY_EXISTS`, update aplicado/reintentado,
`SERVICE_STALE`), concurrencia (carreras de alta y updates optimistas, contador CAS con reintentos) y
carga (`search`, `offeredTo`, `resolveFor`, `create`, `update`, `retryStale`, `delete`). Corridas
reales: `pnpm bench` con defaults (ambos targets) PASS — memoria: idempotencia 4/4, concurrencia 4/4
(CAS 80/80, revisión 81), carga 28.079 llamadas 0 errores, conteos 521/521; Postgres: idempotencia y
concurrencia PASS (CAS 80/80, revisión 81), carga 429 llamadas 0 errores, conteos 521/521. Corrida
focal memoria (`--target memory --rows 50 --iterations 5 --concurrency 4 --duration 1`): idempotencia
4/4, concurrencia 4/4 (CAS 20/20, revisión 21), carga 10.469 llamadas 1 s, 0 errores, conteos 59/59.
`bec75a4 feat(catalog): add local services playground UI` (`engines/catalog/ui/`, script `pnpm ui`):
servidor `node:http` sin dependencias nuevas + HTML/CSS/JS vanilla servido local, backend memoria o
Postgres (`catalog_test_ui_<sufijo>`), base coherente sembrada al iniciar y por `POST /api/seed`
(servicios/artículos/categorías/atributos, 1..5000), comandos `create`/`update` (con
`expectedRevision`)/`remove`, consultas `search`/`offeredTo`/`resolveFor`, y consola de respuestas con
códigos y tiempos. Smoke real de la UI en memoria y Postgres (crear/cargar/actualizar con `SERVICE_STALE`,
borrar, sembrar, buscar, ofrecidos, resolver, `SERVICE_INVALID`, `INVALID_JSON`, 404/405, cambio de
backend y reset); verificado también desde el padre con `node ui/server.mjs --port 4199 --target
memory` (estático, state base 0/8/2/12, seed 3, create, update, offered, resolve, delete).

L19. Gates de la raíz sobre el árbol final (T7): `pnpm check` verde — catálogo 57 archivos / 853
tests y el resto de los motores; `pnpm lint` verde con 0 errores (solo warnings preexistentes de
`max-lines`); `pnpm format:check` verde. Bench y UI no agregaron dependencias; los `.mjs`/`.js` nuevos
quedaron cubiertos por prettier y oxlint.

L20. Pedido del dueño (verbatim): "actualiza el plan para ahora cons ervice e implementalo". Decidido e
implementado: T2/S6 de `v2-gaps.md` (multiempresa por `company_id`, patrón espejo de
`engines/inventory/odd/tasks/multiempresa.md`) aplicado a los cinco dominios incluido `Service`:
`CompanyId` (`InvalidCompanyIdError`), `CatalogSession`/`CompanySession`/`scopeSession`,
`Catalog.open/withPool/withSession` y `Postgres.*` con `companyId` obligatorio, `PostgresSession`
fijando `app.company_id` por transacción con `set_config(..., true)`, repositorios en memoria con
compañía en el constructor, DDL con `company_id` en las 14 tablas, PK/FK compuestas, únicos por
compañía, índices con `company_id` adelante y RLS forzada con `current_company()` en el esquema
`attributes`; adaptadores Postgres filtran/escriben `company_id` en cada sentencia. Evidencia:
`pnpm typecheck` verde; suite completa del catálogo 62 archivos / 880 tests verdes (incluidas
`postgresCompanyIsolation` —mismos ids/sku/firma en `alfa`/`beta`—, `postgresCompanyScope` —falla
cerrada `COMPANY_SCOPE_REQUIRED` y conflicto `COMPANY_SCOPE_CONFLICT`—, `postgresCompanyRls` —rol no
dueño sin `app.company_id` lee 0 filas y alta rechazada 42501, con alcance solo ve su compañía—,
`companyId` e `inMemoryCompanyScope`); bench focal memoria/Postgres PASS con `--company alfa` y smokes
UI memoria/Postgres con `--company alfa`/`beta`; prettier y lint (0 errores) verdes. `v2-gaps.md`
actualizado (S6/T2 con servicios, Estado y Log L1/L2). La migración versionada de schemas vivos sigue
pendiente en `v2-gaps` T1.

L21. Gates finales de la raíz sobre el árbol con multiempresa: `pnpm check` verde (catálogo 62
archivos / 880 tests y el resto de los motores), `pnpm lint` verde con 0 errores (solo warnings
preexistentes de `max-lines`) y `pnpm format:check` verde. `README.md` documenta el alcance de compañía
(`CompanyId`, RLS, claves compuestas, `--company` en bench/UI y errores de alcance). Sin push ni PR.
