import type {
  BelowMinimumEntry,
  StockMinimumKey,
  StockMinimumReader,
} from "@pazos-dev/inventory-core";
import { ArticleId, Quantity, StockMinimum, WarehouseId } from "@pazos-dev/inventory-core";

import type { PgSession } from "../pg/index.js";

/** Fila de `stock_minimum`: la clave es el par y `minimum` nulo es «sin minimo». */
type StockMinimumRow = {
  article_id: string;
  warehouse_id: string;
  minimum: number | null;
};

/** Fila de la lectura global: el par, su disponible y el minimo que no alcanza. */
type BelowMinimumRow = {
  article_id: string;
  warehouse_id: string;
  available: number;
  minimum: number;
};

/**
 * La disponible del par es fisica menos la cantidad restante de las reservas abiertas (activas y
 * confirmadas), recortada en cero, y esa cuenta no se guarda: se hace en la misma consulta que la
 * compara con el minimo, para que la lectura global y el aviso del registro no puedan decir numeros
 * distintos del mismo par.
 *
 * Las sumas van por par y por separado —una fuente para `stock` y otra para `reservation`— porque un
 * `join` de las dos multiplicaria las filas: tres existencias por dos reservas son seis filas, y la
 * fisica saldria duplicada. Los totales son `::int` porque `sum(integer)` es `bigint` y el cliente
 * devuelve un `bigint` como texto.
 *
 * El filtro de la disponible va sobre la subconsulta y no en un `having` del par: la puede nombrar
 * porque ya es una columna calculada, y el `outer where` es donde el cursor compara la posicion.
 */
const SELECT_BELOW_MINIMUM = `
with physical as (
  select article_id, warehouse_id, sum(quantity)::int as quantity
    from stock
   where company_id = $1
   group by article_id, warehouse_id
), committed as (
  select article_id, warehouse_id, sum(remaining_quantity)::int as quantity
    from reservation
   where company_id = $1 and status in ('active', 'confirmed')
   group by article_id, warehouse_id
)
select levels.article_id, levels.warehouse_id, levels.available, levels.minimum
  from (
    select m.article_id, m.warehouse_id, m.minimum,
           greatest(coalesce(p.quantity, 0) - coalesce(c.quantity, 0), 0) as available
      from stock_minimum m
      left join physical p
        on p.article_id = m.article_id and p.warehouse_id = m.warehouse_id
      left join committed c
        on c.article_id = m.article_id and c.warehouse_id = m.warehouse_id
     where m.company_id = $1 and m.minimum is not null
  ) as levels
 where levels.available < levels.minimum`;

/** El orden del par y la comparacion del cursor: articulo y despues almacen, las dos columnas. */
const BELOW_MINIMUM_ORDER = "levels.article_id, levels.warehouse_id";

/** Lectura de minimos por el par articulo + almacen, sin lote. */
export class PgStockMinimumReader implements StockMinimumReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findMany(keys: readonly StockMinimumKey[]): Promise<readonly StockMinimum[]> {
    if (keys.length === 0) {
      return [];
    }

    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<StockMinimumRow>(
      `select article_id, warehouse_id, minimum
        from stock_minimum
        where company_id = $1
          and (article_id, warehouse_id) in (select * from unnest($2::text[], $3::text[]))`,
      [
        company.value,
        keys.map((key) => key.articleId.value),
        keys.map((key) => key.warehouseId.value),
      ],
    );

    return rows.map(
      (row) =>
        new StockMinimum({
          articleId: row.article_id,
          warehouseId: row.warehouse_id,
          minimum: row.minimum,
        }),
    );
  }

  /**
   * Los pares que hoy estan bajo su minimo, en orden de articulo y almacen, como rango del indice de
   * `stock_minimum`: el cursor arranca el tramo y la pagina no recorre los pares que deja atras.
   *
   * El cursor es una posicion y no una fila guardada: la lista es el estado de hoy, asi que un par
   * que entre dos paginas dejo de estar bajo el minimo ya no esta en la secuencia y el lector sigue
   * desde esa posicion en vez de fallar. Con la ultima pagina vacia, la lectura termino.
   */
  async listBelowAfter(
    after: StockMinimumKey | null,
    limit: number,
  ): Promise<readonly BelowMinimumEntry[]> {
    const company = this.#session.requireCompany();

    const { rows } =
      after === null
        ? await this.#session.query<BelowMinimumRow>(
            `${SELECT_BELOW_MINIMUM} order by ${BELOW_MINIMUM_ORDER} limit $2`,
            [company.value, limit],
          )
        : await this.#session.query<BelowMinimumRow>(
            `${SELECT_BELOW_MINIMUM} ` +
              `and (${BELOW_MINIMUM_ORDER}) > ($2, $3) ` +
              `order by ${BELOW_MINIMUM_ORDER} limit $4`,
            [company.value, after.articleId.value, after.warehouseId.value, limit],
          );

    return rows.map((row) => ({
      articleId: new ArticleId(row.article_id),
      warehouseId: new WarehouseId(row.warehouse_id),
      available: new Quantity(row.available),
      minimum: new Quantity(row.minimum),
    }));
  }
}
