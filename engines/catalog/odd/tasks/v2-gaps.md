# Brechas del catálogo para un producto real

El motor cubre identidad de artículos, variantes, categorías planas, atributos y compatibilidad. Eso es
la base estructural, pero no alcanza para reemplazar el catálogo de un producto en producción: falta
código de barras, imágenes, vocabulario de atributos, búsqueda con filtros, aislamiento por
compañía, borrado lógico y camino de migración.

Origen: `docs/engine-fit-system-tech-v2.md` (cobertura, limitaciones 4, 5 y 6). Los servicios tienen su
propio plan en `odd/tasks/servicios.md`; los precios no son del catálogo.

Estado: **T2 implementado (multiempresa por `company_id` en los cinco dominios, incluidos servicios,
ver Log L2).** El resto sigue sin implementar; el orden de las tareas es causal: primero el sustrato
(migraciones), después los datos nuevos, y al final la búsqueda, que depende de casi todo.

## Specs

- **S1** — Un artículo puede tener uno o varios códigos de barras, únicos en el catálogo y buscables.
- **S2** — Un artículo puede tener imágenes; el binario no vive en el catálogo, solo su referencia.
- **S3** — Los valores de atributo usados en compatibilidad pertenecen a un vocabulario canónico: un
  valor fuera del vocabulario se rechaza en vez de guardarse como texto libre.
- **S4** — La búsqueda filtra por código de barras, SKU, categoría y valores de atributo, y ordena por
  nombre, con paginación por cursor.
- **S5** — Un artículo o categoría se da de baja lógicamente y se puede reactivar; el historial y las
  referencias desde otros sistemas no se rompen.
- **S6** — Todo catálogo está aislado por compañía, con la misma estrategia que usa el motor de
  inventario (`company_id` en toda tabla), no por schema físico. El alcance incluye los cinco dominios
  del catálogo —atributos, categorías, artículos, compatibilidades y servicios con sus variantes,
  objetivos y repuestos—: cada tabla lleva `company_id text not null`, las claves primarias y foráneas
  son compuestas `(company_id, id)` y los únicos (sku, firma de compatibilidad, ids de variante) son
  por compañía. La compañía es alcance de la instancia (se entrega al armar el motor y la sesión la
  fija en `app.company_id` por transacción, con RLS forzada), no un parámetro de puertos, DTOs ni
  casos de uso; sin alcance la sesión falla cerrado.
- **S7** — El esquema tiene camino de migración: versiones aplicables sobre una base viva, sin dropear
  schemas.
- **S8** — El catálogo no conoce stock, precios de venta ni costos: el stock es del inventario y el
  precio de transacción es de la venta.

## Tasks

- **T1** · S7 · inline · `feat(catalog): add versioned schema migrations` — runner de migraciones
  `up`/`down` sobre los cuatro schemas existentes y `schema --check` en vez de `drop … cascade`; el
  reseteo destructivo queda solo para bases de test.
- **T2** · S6 · worker · `feat(catalog): scope every table by company` — `company_id` en las 14 tablas
  de los cinco dominios (incluidas `services`, `service_variants`, `service_variant_targets`,
  `service_spare_categories` y `service_spare_parts`), claves compuestas y únicos por compañía, índices
  con `company_id` adelante, RLS forzada con `app.company_id` fijado por transacción, alcance de
  instancia en `Catalog`/`Postgres`/sesión/adaptadores en memoria (sin tocar puertos ni DTOs), tests
  de aislamiento entre dos compañías (incluida RLS con rol no dueño) y bench/UI con compañía; los
  catálogos de prueba se recrean con `createSchema` y la migración de schemas vivos sigue en T1.
- **T3** · S1 · worker · `feat(catalog): add article barcodes` — tabla de códigos, único por compañía,
  validación de formato, caso de uso de alta y baja, y búsqueda por código.
- **T4** · S3 · worker · `feat(catalog): add canonical attribute values` — vocabulario de valores por
  atributo, validación al escribir el artículo y al declarar compatibilidad, y migración de los valores
  existentes con reporte de los que no encajan.
- **T5** · S5 · inline · `feat(catalog): add logical deletion` — `deletedAt` en artículo y categoría,
  baja y reactivación, y reglas de unicidad que ignoren lo dado de baja.
- **T6** · S2 · inline · `feat(catalog): add image references` — tabla de referencias (URL o clave de
  objeto), posición, y caso de uso de alta/baja sin tocar el binario.
- **T7** · S4 · worker · `feat(catalog): search by barcode, sku and attributes` — filtros nuevos en
  `ArticleQueries.search` con índices por columna y cursoreo estable.
- **T8** · S1–S7 · inline · `test(catalog): cover barcodes, vocabulary and search filters` — unicidad por
  compañía, valor fuera de vocabulario rechazado, baja lógica que no rompe unicidad, búsqueda por cada
  filtro y aislamiento entre compañías.

## Pendiente de decisión

- **Servicios.** Decidido como agregado propio ofrecido a una categoría (y su subárbol), con variantes
  por marca/modelo y repuestos sugeridos; su plan está en `odd/tasks/servicios.md`.
- **Marca y modelo como atributos** es decisión tomada y válida. Lo único que agrega este plan es el
  vocabulario canónico (S3/T4), que es lo que evita que un typo rompa la compatibilidad en silencio.
- **Dos tipos de ítem** (vendible vs repuesto de reparación) hoy son dos tablas en el producto. Con el
  catálogo, la salida natural es un solo `Article` con un atributo `kind`. Definir si eso es suficiente
  antes de escribir T1.

## Log

L1. Pedido del dueño (verbatim): "actualiza el plan para ahora cons ervice e implementalo". Decidido:
S6/T2 se extienden a los cinco dominios del catálogo, incluido `Service` con sus variantes, objetivos y
repuestos (14 tablas), antes de implementar.

L2. T2 implementado (S6) en la rama actual, con `Service` incluido: `CompanyId` en
`src/core/domain/shared/companyId.ts` (texto opaco recortado, sin FK ni tabla `companies`);
`CompanyScopeError`/`CompanyScopeConflictError`; sesión acotada (`CatalogSession`/`CompanySession`,
`app.company_id` por transacción con `set_config(..., true)`, sin reacotar a otra compañía);
`Catalog.open/withPool/withSession` y `Postgres.*` con `companyId` obligatorio; repositorios en
memoria con compañía en el constructor; DDL de las 14 tablas con `company_id`, PK/FK compuestas,
únicos por compañía, índices con `company_id` adelante y RLS forzada (`current_company()` en el
esquema `attributes`, policies `using`/`with check`); 5 adaptadores Postgres filtrando/escribiendo
`company_id` en cada sentencia. Commits `f813956` (sesión y schema), `ac805fc` (adaptadores),
`17793ba` (bench y UI con `--company`) y `039af77` (suites adaptadas y de aislamiento/RLS). Evidencia:
suite del catálogo 62 archivos / 880 tests verdes; typecheck, prettier y lint (0 errores) verdes; smokes
de bench y UI con compañía. La migración versionada de schemas vivos (T1) queda pendiente.

L3. Gates de la raíz verdes sobre el árbol final: `pnpm check` (catálogo 62 archivos / 880 tests y el
resto de los motores), `pnpm lint` (0 errores) y `pnpm format:check`. `README.md` documenta la
multiempresa por `company_id` incluidos servicios; sin push ni PR.
