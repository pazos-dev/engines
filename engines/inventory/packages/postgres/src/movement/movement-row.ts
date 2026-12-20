import { LocationId, LotId, Movement, Quantity } from "@pazos-dev/inventory-core";
import type { MovementAllocationEntry } from "@pazos-dev/inventory-core";

/**
 * Columnas con las que se reconstruye un movimiento.
 *
 * Van listadas y no con `select *` para que la lectura nombre lo que necesita: una columna nueva del
 * esquema no cambia lo que el adaptador devuelve, y el orden de las columnas deja de importar.
 *
 * `company_id` va primero porque encabeza la clave y acota toda consulta. La entidad no lo lleva: la
 * empresa es el alcance del motor, no un dato del hecho.
 */
export const MOVEMENT_COLUMNS =
  "company_id, id, article_id, reason, reference, actor_id, reservation_id, origin_warehouse_id, " +
  "origin_lot_id, origin_location_id, destination_warehouse_id, destination_lot_id, " +
  "destination_location_id, quantity, occurred_at";

/** Fila cruda de `movement`, sin interpretar: lote y ubicacion son columnas opcionales por lado. */
export type MovementRow = {
  readonly company_id: string;
  readonly id: string;
  readonly article_id: string;
  readonly reason: string;
  readonly reference: string | null;
  readonly actor_id: string | null;
  readonly reservation_id: string | null;
  readonly origin_warehouse_id: string | null;
  readonly origin_lot_id: string | null;
  readonly origin_location_id: string | null;
  readonly destination_warehouse_id: string | null;
  readonly destination_lot_id: string | null;
  readonly destination_location_id: string | null;
  readonly quantity: number;
  readonly occurred_at: Date;
};

/**
 * El movimiento vuelve por su constructor y no por asignacion de campos: el dominio revalida lo que
 * lee, y los efectos —con su lote y su ubicacion— se derivan de las mismas reglas que al registrarlo.
 *
 * `occurred_at` es `timestamptz`, que guarda el instante: el driver lo devuelve como `Date` y la
 * regla del dominio lo acepta tal cual, sin pasar por cadena.
 */
export function movementFromRow(row: MovementRow): Movement {
  return new Movement({
    id: row.id,
    articleId: row.article_id,
    reason: row.reason,
    reference: row.reference,
    actorId: row.actor_id,
    reservationId: row.reservation_id,
    originWarehouseId: row.origin_warehouse_id,
    originLotId: row.origin_lot_id,
    originLocationId: row.origin_location_id,
    destinationWarehouseId: row.destination_warehouse_id,
    destinationLotId: row.destination_lot_id,
    destinationLocationId: row.destination_location_id,
    quantity: row.quantity,
    occurredAt: row.occurred_at,
  });
}

/**
 * Columnas con las que se reconstruye la asignacion de un movimiento.
 *
 * `side` es el lado del hecho y llega de la tabla con su `check`: los dos valores son los del efecto.
 * El almacen no esta porque ya lo dice el movimiento, y la cantidad es la parte que le toco a esa
 * identidad, no la del hecho.
 */
export const MOVEMENT_LOT_COLUMNS = "movement_id, side, lot_id, location_id, quantity";

/** Fila cruda de `movement_lot`: una identidad del reparto y la cantidad que recibio. */
export type MovementLotRow = {
  readonly movement_id: string;
  readonly side: "in" | "out";
  readonly lot_id: string | null;
  readonly location_id: string | null;
  readonly quantity: number;
};

/**
 * La asignacion guardada, como dato del hecho.
 *
 * Se arma con los valores del dominio —el lote y la ubicacion vuelven a validarse, la cantidad vuelve a
 * ser una cantidad— y no se recalcula: es exactamente lo que el registro dejo escrito.
 */
export function allocationFromRows(
  rows: readonly MovementLotRow[],
): readonly MovementAllocationEntry[] {
  return rows.map((row) => ({
    direction: row.side,
    lotId: row.lot_id === null ? null : new LotId(row.lot_id),
    locationId: row.location_id === null ? null : new LocationId(row.location_id),
    quantity: new Quantity(row.quantity),
  }));
}
