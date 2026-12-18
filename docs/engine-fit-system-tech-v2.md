# Encaje de los motores con System-Tech 2.0

Análisis de si los motores `inventory` y `catalog` de este monorepo pueden ser la base del
inventario y el catálogo del backend de System-Tech v2 (`Beim-System-Tech-2.0/apps/api`: NestJS 11 +
Kysely + PostgreSQL, 12 contextos, 175 migraciones).

Fecha: 2026-12-12. Base: inspección read-only de los tres repositorios. Nada de este documento está
implementado.

## Veredicto

| Motor | ¿Sirve mínimamente? | Por qué |
| --- | --- | --- |
| `inventory` | **Sí, para el núcleo de existencias** | Movimientos, transferencias, ajustes, reservas y concurrencia están mejor resueltos que en el backend actual. Le falta todo lo que toca dinero. |
| `catalog` | **No, hoy** | Cubre menos de un tercio de lo que el catálogo de System-Tech hace. Sirve como base estructural, no como reemplazo. |

El conflicto de fondo no es "faltan features": **System-Tech es lot-céntrico con costo y proveedor; el
motor es par-céntrico con cantidad.**

## Cobertura

### Catálogo

| Capacidad | System-Tech hoy | `catalog` |
| --- | --- | --- |
| Ítems | `products` + `stock_parts` (dos tablas) | `Article` único con variantes |
| Código de barras único + búsqueda | Sí | **No existe** |
| SKU | Generado `CAT-BRA-MODEL` | Solo en la variante, texto libre; el automático es un UUID |
| Precio / costo / moneda / ofertas | Sí | **No existe** (ver "Decisiones") |
| Imágenes | `image_filename` + upload | **No existe** |
| Marca / modelo / colores | Hoy ya se manejan como **atributos** (decidido) | Atributos, sin tipado ni vocabulario |
| Servicios de reparación | Entidad + precios por modelo | **No existe** |
| Calidades | Catálogo propio | Atributo |
| Categorías | Planas | Planas (paridad) |
| Compatibilidad artículo↔modelo | Cero filas = universal | Equivalente: target vacío = sirve todo |
| Búsqueda | Nombre + barcode + SKU + 8 filtros, cursor | Solo nombre |
| Borrado lógico | `is_active` + `reactivate` | Duro, sin papelera |
| Multiempresa | No (single-tenant) | **No tiene `company_id`**: aísla por schema |
| Migraciones | 175 con `up`/`down` | **No hay**: `createSchema` dropea los schemas |

### Inventario

| Capacidad | System-Tech hoy | `inventory` |
| --- | --- | --- |
| Depósitos y ubicaciones | `warehouses` + `furniture` (geometría mm, capacidad) | Depósito + `segments` de texto, sin geometría |
| Existencias | `stock_quantity` denormalizado + `remaining_quantity` | Proyección por par, reconstruible desde el histórico |
| Movimientos | Append-only con `previous/new_quantity` | Append-only, inmutable, con efectos |
| Transferencias | Sí | Sí, entre depósitos y ubicaciones |
| Ajustes / write-off | Sí; write-off exige proveedor | Sí; el proveedor no es asunto del motor |
| Lotes | `stock_lots` con costo, proveedor, moneda, compra | `lotId` opaco: solo identidad, sin metadatos |
| FIFO por proveedor | Es el corazón de las ventas | No: el llamador nombra el lote (por diseño) |
| Valuación de stock | Reporte propio | No hay dinero en el motor |
| Mínimos / bajo stock | `min_stock` + filtro + dashboard | Mínimo sí; la alerta es valor de retorno, no persiste |
| Reservas de stock | No tiene | Sí, con expiración (falta el barrido) |
| Conteo físico | No tiene | No tiene |
| Concurrencia | Transacciones | Advisory locks por par + CAS + idempotencia |
| Quién movió qué | Permisos HTTP | No hay actor en el movimiento |
| Multiempresa | No | `company_id` + RLS en todas las tablas |

## Decisiones tomadas

- **D1 — Tres precios, tres dueños.** Precio de lista en el catálogo; precio de transacción congelado en
  la línea de venta; costo en compras y en el lote.
- **D2 — El precio de lista va en `catalog`, en tabla propia (`prices`), fuera del agregado `Article`.**
  Motivo: el precio está en la ruta caliente de lectura (todo listado, carrito y presupuesto lo muestra)
  y el listado filtra por oferta y ordena por precio: eso tiene que ser SQL, no una segunda consulta ni
  una proyección. Fuera del agregado para que un cambio de precio no bumpee `revision` del artículo y
  choque con ediciones concurrentes de descripción.
- **D3 — Herencia de precio**: el artículo tiene precio y cada variante puede sobrescribirlo.
  Resolución `precio(variante) ?? precio(artículo)`, igual para la oferta. El que hereda no tiene fila.
- **D4 — El costo vive en `purchasing` + lote** (`stock_lots`: costo unitario, proveedor, moneda,
  compra). Nunca en el motor de inventario: el core no tiene dinero por diseño.
- **D5 — Correcciones de costo son eventos, no ediciones.** `cost_adjustment(lotId, amount, reason,
  occurred_at)` append-only. Un `UPDATE` de `unit_cost` mueve retroactivamente el costo de venta y la
  valuación de meses cerrados.
- **D6 — El markup de margen y la valuación se calculan en la proyección de reportes del host.**
  `valuación = Σ stock.quantity × costo vigente del lote`; cruzar precio y costo ya exige proyectar.
- **D7 — El lote sigue siendo opaco en el motor**, pero el motor debe validarlo: puerto `LotCatalog` que
  devuelve hechos (artículo dueño, si está cerrado) y cuatro reglas en el dominio. Sin cambios de
  esquema. Plan: `engines/inventory/odd/tasks/lot-validation.md`.
- **D8 — Marca y modelo como atributos es una decisión válida.** Lo que falta no es la entidad: es el
  vocabulario canónico. Con texto libre, la compatibilidad compara strings y un typo produce un producto
  incompatible sin ningún error visible.

## Decisiones de la revisión con el humano

Segunda vuelta (2026-12-13): el dueño revisó las brechas contra System-Tech y decidió. Lo marcado aqui
supera lo que arriba dice; nada de esto está implementado tampoco.

- **D9 — El costo va a facturación, no a compras+lote.** Facturación es la dueña de todo el dinero; supera
  al dueño del costo de D4. La valuación sigue siendo una proyección del host (D6), ahora cruzando
  facturación × inventario. El motor de inventario se queda sin plata, como estaba.
- **D10 — El movimiento guarda quién lo hizo.** `actorId` opaco en el DTO: la identidad se valida en el
  motor, el significado lo tiene `identity`. Cierra la limitación 8.
- **D11 — FIFO por defecto en la salida.** Una salida de un artículo con lotes y sin lote indicado
  reparte FIFO por primera entrada; el lote explícito sigue ganando. El movimiento queda con los lotes
  que consumió, auditables. FEFO sigue fuera: no hay vencimientos en el motor.
- **D12 — Compras y proveedor no son del motor.** Confirma el borde: inventario es verdad física y de
  cantidades, comprar es un compromiso económico con un tercero. La regla «write-off exige proveedor» la
  coordina el host entre compras e inventario.
- **D13 — Schema siempre en el repo + migraciones.** Crear desde cero versionado y migraciones
  `up`/`down`, con el SQL del schema siempre disponible. Cierra la limitación 3 para `inventory`.
- **D14 — Geometría de ubicaciones pospuesta.** El nivel `furniture` (plano, capacidad en mm) queda
  para más adelante; el motor sigue con segmentos de texto.
- **D15 — Mínimos: query global + comunicación en el movimiento.** Falta «todo lo que está hoy bajo
  mínimo», y además el registro de un movimiento comunica por un puerto de salida (sink) que un par
  tocado quedó bajo mínimo o sin stock. La distribución (email, cola, dashboard) es del host: el motor
  emite el hecho. Si «sin stock» avisa también para pares sin mínimo se define en el slice.
- **D16 — Los lotes del par ya se listan; los datos del lote se agregan desde afuera.**
  `LotAvailabilityQueries.byPair` devuelve los lotes del par con físico/reservado/disponible, en orden
  de ingreso: es la lista con la que el usuario elige qué lote mover. El proveedor y el resto de los
  datos del lote los agrega el host cruzando con el maestro de facturación (D9): el motor no conoce al
  proveedor (D12) y la lista igual sirve porque muestra qué lote hay y cuánto queda.
- **D17 — Composición del host: un pool, un orquestador, listados por vista.** Los motores montan sus
  fachadas sobre UN pool (`InventoryDb.fromPool`) y nunca se llaman entre sí: los coordina un servicio
  del host arriba de todos. Un flujo de unidad (una venta) hace 2-3 lecturas indexadas en paralelo
  contra la misma base — submilisegundo cada una, es el costo correcto. Una pantalla de listado nunca
  compone motor por motor: es una vista SQL del host que cruza schemas y pagina por cursor (el patrón
  D6 generalizado). La línea de venta y el consumo de stock tienen que commitear juntos: el patrón de
  sesión del adaptador (`transaction` se une a la que abrió quien llama) es el molde para compartir la
  transacción entre motores cuando exista facturación; la compensación es el plan B.
- **D18 — El precio no es del catálogo.** El precio es una entidad propia, posiblemente de facturación
  (decisión del dueño: «plan de precios no le corresponde a catalogo eso es una enteidad propia aparte
  posiblemente a facturas»). Supera a D1–D3 en lo que le asignaban el precio de lista al catálogo; el
  plan se movió de `engines/catalog/odd/tasks/prices.md` a `odd/tasks/precios.md`.

## Limitaciones ordenadas por riesgo

1. **Ningún motor tiene dinero.** Ni costo, ni precio, ni valuación, ni margen. Resuelto por D1–D6, D9 y D18.
2. **El lote con metadatos no cabe en el motor.** Resuelto por D7: maestro en la app, cantidad en el motor.
3. **Sin migraciones en ninguno de los dos (bloqueante para producción).** El backend vivo tiene 175.
4. **El catálogo no es "mínimo"**: sin barcode, imágenes, servicios, búsqueda por SKU ni `company_id`.
5. **`catalog` aísla por schema, no por fila**: si la v2 es multiempresa, hay que decidirlo antes de escribir.
6. **Defectos de RLS en `inventory`**: las políticas usan `using` sin `WITH CHECK` y `enable` en vez de
   `force`. Hoy la defensa es el adaptador, no la base.
7. **Ubicaciones duplicadas**: el nivel `furniture` (plano y capacidad) queda solo en la app; el motor
   recibe el compartimento como `locationId`.
8. **Sin actor en el movimiento**: se pierde auditoría de quién ajustó stock.
9. **Sin barrido de reservas vencidas**: nada escribe `expired`.
10. **Sin acto de inventario físico**: solo ajustes sueltos.

## Qué hay que construir

| Slice | Tamaño | Contenido | Plan |
| --- | --- | --- | --- |
| `inventory`: validación de lote | **S** | puerto `LotCatalog`, cuatro reglas, tests | `engines/inventory/odd/tasks/lot-validation.md` |
| `inventory`: FIFO por defecto | **M** | reparto FIFO por primera entrada cuando la salida no nombra lote; lote explícito gana; D11 | — |
| `inventory`: bajo mínimo global + avisos | **M** | «todo lo que está hoy bajo mínimo» con cursor y sink de avisos al registrar un movimiento: bajo mínimo y sin stock (D15) | — |
| `facturación`: precios | **M** | entidad de precio propia (no del catálogo): herencia artículo→variante y oferta con ventana | `odd/tasks/precios.md` |
| `catalog`: piezas que faltan | **XL** | barcode, imágenes, servicios, vocabulario de atributos, búsqueda con filtros, `company_id`, baja lógica, migraciones | `engines/catalog/odd/tasks/v2-gaps.md` |
| `inventory`: a producción | **M** | `WITH CHECK` + `force` en RLS, actor en movimientos, barrido de reservas, migraciones | — |
| Migración de datos | **L** | lotes, existencias, histórico de movimientos, compatibilidades | — |
| `identity` | **XL** | usuarios, sesiones, tenencia, autorización | `engines/identity/odd/tasks/identity-engine.md` |

## Fuera de alcance

Microservicios, Redis obligatorio, broker de eventos, herencia de roles, ABAC, permisos por usuario
fuera de roles, SSO/MFA, y `company_id` en los motores de negocio como feature de esta tanda.
