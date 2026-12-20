# Precios de lista

> **Plan superado (T4.5).** Este borrador quedó reemplazado por el plan vigente del motor de
> precios: [`engines/pricing/odd/tasks/pricing.md`](../../engines/pricing/odd/tasks/pricing.md).
> El sujeto pasó a `sellableId` opaco (sin herencia artículo→variante), el dueño es el motor
> `engines/pricing` y no el catálogo, y la implementación vive en `engines/pricing/packages/`.
> Se conserva este texto como historial del destino original y de sus decisiones; no se implementa
> su S1 de herencia ni sus tasks.

> **Dueño: facturación, no el catálogo.** Decisión del dueño: el precio es una entidad propia y no le
> corresponde al catálogo. Este plan se movió de `engines/catalog` a `odd/tasks`; sigue como
> borrador y se relee contra ese dueño antes de implementarlo. Las menciones a `catalog`, `Article`
> y sus consultas son del destino original.


El catálogo hoy no tiene dinero: ni precio, ni moneda, ni oferta. El precio de venta de un artículo
vive en el backend del producto (`products.price`), y eso obliga a que cualquier listado con precio
cruce dos sistemas.

Decisión original (superada en el dueño por D18): **el precio de lista entraba al catálogo, en
tabla propia, fuera del agregado `Article`.** Motivo: el precio está en la ruta caliente de lectura
(todo listado, carrito y presupuesto lo muestra) y el listado filtra por oferta y ordena por precio. Eso
tiene que resolverse en SQL, no con una segunda consulta ni con una proyección. Fuera del agregado para
que un cambio de precio no bumpee `revision` del artículo y choque con ediciones concurrentes.

Estado: **diseño cerrado, sin implementar.**

## Specs

- **S1** — El artículo tiene precio de lista; cada variante puede sobrescribirlo. El que hereda no tiene
  fila: la resolución es `precio(variante) ?? precio(artículo)`.
- **S2** — Un artículo puede tener una oferta con ventana de vigencia. Dentro de la ventana la oferta
  gana; fuera, gana el precio de lista. Dos ofertas del mismo sujeto no pueden solaparse.
- **S3** — La resolución de precio para un listado se hace en lote: una sola lectura para N artículos,
  nunca una consulta por artículo.
- **S4** — El listado puede ordenar por precio y filtrar por rango de precio y por "tiene oferta", en SQL.
- **S5** — El importe se guarda en unidades menores enteras (`amountMinor`), nunca en coma flotante. La
  moneda es un código ISO de tres letras.
- **S6** — Todo cambio de precio deja un registro append-only con fecha y origen (`list | offer | manual`).
- **S7** — El precio es dato del catálogo, no del inventario: el motor de inventario sigue sin dinero.
- **S8** — El precio de transacción no se guarda acá: la venta lo congela en su línea.

## Tasks

- **T1** · S5 · inline · `feat(catalog): add money and price value objects` — `Money { amountMinor,
  currency }` con validación de signo y de moneda ISO, y `PriceWindow` como value object del rango
  `[startsAt, endsAt)`. Sin dependencias nuevas.
- **T2** · S1, S5 · inline · `feat(catalog): add list price to articles and variants` — `Price` como
  sujeto (`article` | `variant`), reglas de resolución con herencia y errores nombrados.
- **T3** · S2, S6 · inline · `feat(catalog): add offers with validity window` — oferta sobre sujeto, no
  solapamiento, registro append-only de cambios, casos de uso `setListPrice`, `setOffer`, `clearOffer`.
- **T4** · S3 · inline · `feat(catalog): resolve prices in batch` — `PriceQueries.resolve` y
  `resolveMany`, con la oferta evaluada contra el instante recibido (el core no lee el reloj).
- **T5** · S4 · inline · `feat(catalog): sort and filter articles by price` — `ArticleQueries.search`
  gana `sortBy` (`name | price`), `priceMin`/`priceMax` y `hasOffer`, resueltos en SQL con join.
- **T6** · S1–S6 · inline · `feat(catalog): persist prices in postgres` — schema `catalog_prices`
  (`item_price`, `item_offer`, `price_change`), índices para orden por precio, y el `--check` de
  `generate-sql`.
- **T7** · S1–S6 · inline · `test(catalog): cover price resolution and inheritance` — herencia
  artículo→variante, límites de la ventana de oferta, ofertas solapadas rechazadas, resolución en lote,
  orden y filtro por precio, y que en ningún camino aparezca un decimal flotante.

## Decisiones tomadas

> Borrador del destino original; D18 las supera en lo que asignan el precio de lista al catálogo.

- **D1** — El precio de lista vive en `catalog`; el de transacción en ventas; el costo en compras y lote.
- **D2** — Tabla propia y casos de uso propios, fuera de `Article`: un cambio de precio no toca la
  revisión del artículo.
- **D3** — Herencia con sobrescritura por variante; la oferta sigue la misma regla de sujeto.
- **D4** — `Money` propio del catálogo (importes en unidades menores). El catálogo no puede importar el
  `Money` de `contability` porque un motor no importa el paquete de otro; unificar los dos es una decisión
  de kernel aparte.
- **D5** — La resolución es una consulta batch: el listado nunca hace una lectura de precio por artículo.

## Pendiente de decisión

- ¿La moneda es una sola por compañía (y el precio no la declara) o cada precio lleva la suya? Hoy el
  backend de System-Tech tiene `currency` por producto con default `UYU`.
- Si en el futuro aparecen listas por cliente, canal o campañas con reglas, eso es un motor de precios
  aparte que resuelve por encima de este. No se implementa ahora.
