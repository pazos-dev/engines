# Brechas del catálogo para un producto real

El motor cubre identidad de artículos, variantes, categorías planas, atributos y compatibilidad. Eso es
la base estructural, pero no alcanza para reemplazar el catálogo de un producto en producción: falta
código de barras, imágenes, vocabulario de atributos, búsqueda con filtros, aislamiento por
compañía, borrado lógico y camino de migración.

Origen: `docs/engine-fit-system-tech-v2.md` (cobertura, limitaciones 4, 5 y 6). Los servicios tienen su
propio plan en `odd/tasks/servicios.md`; los precios no son del catálogo.

Estado: **diseño cerrado, sin implementar.** El orden de las tareas es causal: primero el sustrato
(migraciones, aislamiento), después los datos nuevos, y al final la búsqueda, que depende de casi todo.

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
  inventario (`company_id` en toda tabla), no por schema físico.
- **S7** — El esquema tiene camino de migración: versiones aplicables sobre una base viva, sin dropear
  schemas.
- **S8** — El catálogo no conoce stock, precios de venta ni costos: el stock es del inventario y el
  precio de transacción es de la venta.

## Tasks

- **T1** · S7 · inline · `feat(catalog): add versioned schema migrations` — runner de migraciones
  `up`/`down` sobre los cuatro schemas existentes y `schema --check` en vez de `drop … cascade`; el
  reseteo destructivo queda solo para bases de test.
- **T2** · S6 · worker · `feat(catalog): scope every table by company` — `company_id` en las tablas de
  catálogo, claves compuestas, filtro obligatorio en cada puerto y política de aislamiento; decisión
  previa: columna + filtro (como inventario) y no schema por catálogo. Migración de los schemas por
  catálogo existentes.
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
