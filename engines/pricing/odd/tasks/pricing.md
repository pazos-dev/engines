# Pricing — motor de precios

Documento de sesión de la tarea T4 del plan maestro `odd/tasks/erp-modular.md`: motor de precios por
unidad vendible (`sellableId`), multiempresa, en `engines/pricing` con `@pazos-dev/pricing-core` y
`@pazos-dev/pricing-postgres`. Estado: plan escrito; el detalle fino se cierra antes de T4.1 (ver
`## Abiertos`).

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

- **`PriceList`** — `{ id, name, active }`; agrupa precios comerciales. Un alta/edición de lista no
  toca precios ya publicados.
- **`PriceEntry`** — entrada append-only: `{ id, listId, sellableId, amount: Money, validFrom,
  validTo? (null = abierta), origin: "list" | "offer" | "manual", supersedesId? }`. Una entrada no se
  edita ni se borra; el cambio de precio agrega la versión siguiente (y cierra la vigencia anterior
  cuando corresponda).
- **Resolución** — `resolve(listId, sellableId, at)` determinista (una sola entrada vigente para
  `(empresa, lista, sellableId, moneda)` en el instante `at`); `resolveMany` en lote para listados
  (nunca una lectura por ítem); límite `[validFrom, validTo)` con `to` excluyente.
- **Comandos** — crear/renombrar/activar/desactivar lista; agregar precio con vigencia; cerrar
  vigencia; agregar oferta con ventana; consultas de historial append-only.
- **Puertos** — `PriceListRepository`, `PriceEntryRepository` (o el que fije el diseño concreto).
- **Entrada de la resolución** — `sellableId` es un string opaco; Pricing nunca consulta Catalog,
  Party ni Billing. El host resuelve el `sellableId` (por ejemplo `variantId` de un artículo o
  servicio) y el `priceListId` asignado al cliente si corresponde.

## Invariantes

- Sin solapes de vigencia por `(empresa, lista, sellableId, moneda)` en ningún instante: validación
  en dominio y constraint de exclusión en Postgres (`btree_gist` o equivalente, con extensión
  declarada en migración si hace falta) que rechaza dos altas concurrentes aunque el dominio lea antes
  de escribir.
- Un único precio vigente por consulta; `resolve` devuelve `null` si no hay entrada vigente (no hay
  fallback oculto entre artículos y variantes).
- Los importes usan `Money` de `@pazos-dev/money`; nada de `number` para dinero.
- Los cambios de precio son append-only: se conserva historial consultable con vigencia y origen.
- Idempotencia en agregar precio/oferta si se expone clave de host (definir en T4.3 según D4).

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

- Schema `pricing`, migraciones `up`/`down`, tablas de listas y entradas, índices para resolución por
  fecha y lote, constraint de exclusión por `(company_id, list_id, sellable_id, currency, validity)`,
  RLS `ENABLE` + `FORCE` + `USING`/`WITH CHECK` (D2).
- Adaptador en memoria con paridad de contrato; runner idempotente y tests de concurrencia.

## Tasks

- **T4.1** · S4 · worker · `feat(pricing): scaffold pricing engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles, `tests/public-api.test.mjs`.
- **T4.2** · S4 · worker · `feat(pricing): add price list and entry domain` — `SellableId` opaco,
  `PriceList`, `PriceEntry`, vigencia `[from, to)`, reglas de no solape, errores nombrados y tests de
  límites/inmutabilidad.
- **T4.3** · S4 · worker · `feat(pricing): add commands, queries and memory adapter` — comandos de
  lista/precio/oferta; `resolve` y `resolveMany` por fecha; adaptador en memoria; tests de contrato.
- **T4.4** · S4 · worker · `feat(pricing): persist prices in postgres with exclusion constraint` —
  schema, migraciones, RLS, constraint de exclusión, tests de concurrencia y paridad.
- **T4.5** · S4 · worker · `docs(pricing): document pricing model and retire old draft` — README con
  modelo, puertos, errores y esquema; puntero en `odd/tasks/precios.md` al plan nuevo; verificación
  final de gates.

## Abiertos (cerrar antes de T4.1)

- Moneda por lista o por entrada (la unicidad pide moneda en la clave; falta decidir si una lista
  restringe monedas).
- Si una oferta es un origen de la misma entrada o una entidad separada.
- Forma exacta de la constraint de exclusión y si se requiere la extensión `btree_gist`.
- Si el host necesita clave de idempotencia en `addPrice` y en qué operación.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5).
