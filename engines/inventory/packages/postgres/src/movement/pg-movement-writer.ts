import type {
  CompanyId,
  Movement,
  MovementInsertion,
  MovementWriter,
} from "@pazos-dev/inventory-core";
import { ApplicationError } from "@pazos-dev/inventory-core";

import type { PgSession } from "../pg/index.js";
import { PgMovementReader } from "./pg-movement-reader.js";

/**
 * El conflicto se reintenta porque puede ser el de una transaccion que se deshizo, pero reintentar no
 * resuelve una fila que no se puede ver: el tope corta el ciclo en vez de esperar para siempre.
 */
const MAX_ATTEMPTS = 3;

/**
 * El insert choco con el id y despues de reintentar la fila guardada nunca aparecio.
 *
 * Es del catalogo y no un `Error` plano: quien atrapa `ApplicationError` clasifica el fallo sin
 * conocer esta clase, y el nombre dice que el hecho no se pudo leer de vuelta.
 */
export class MovementReadBackError extends ApplicationError {
  readonly movementId: string;

  constructor(movementId: string) {
    super(
      `the movement ${movementId} could not be read back after the insert reported a conflict`,
      "MovementReadBackError",
    );

    this.movementId = movementId;
  }
}

/** Lo unico que hace falta saber del insert: si devolvio la fila es porque la escribio. */
type InsertedRow = { readonly id: string };

const INSERT = `insert into movement (company_id, id, article_id, reason, reference, actor_id,
  reservation_id, origin_warehouse_id, origin_lot_id, origin_location_id, destination_warehouse_id,
  destination_lot_id, destination_location_id, quantity, occurred_at)
values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
on conflict (company_id, id) do nothing
returning id`;

const INSERT_ALLOCATION_COLUMNS = "(company_id, movement_id, side, lot_id, location_id, quantity)";
const ALLOCATION_COLUMNS_PER_ROW = 6;

function allocationPlaceholders(count: number): string {
  return Array.from({ length: count }, (_, index) => {
    const first = index * ALLOCATION_COLUMNS_PER_ROW;

    return (
      `($${first + 1}::text, $${first + 2}::text, $${first + 3}::text, $${first + 4}::text, ` +
      `$${first + 5}::text, $${first + 6}::int)`
    );
  }).join(", ");
}

/**
 * Escritor del historial de movimientos.
 *
 * La repeticion la resuelve el indice unico de `id`, nunca una lectura previa: entre la lectura y el
 * insert cabe otro registrador del mismo hecho. El movimiento que vuelve en `alreadyRecorded` se lee
 * con la misma consulta del lector, para que sea exactamente el guardado.
 */
export class PgMovementWriter implements MovementWriter {
  readonly #session: PgSession;
  readonly #movements: PgMovementReader;

  constructor(session: PgSession) {
    this.#session = session;
    this.#movements = new PgMovementReader(session);
  }

  async insert(movement: Movement): Promise<MovementInsertion> {
    // La ventana compartida de la empresa la toma la transaccion al abrirse, antes del `begin`: adentro
    // de la del registro no abre otra, asi que el hecho y su bloqueo commitean juntos.
    return this.#session.transaction(undefined, async () =>
      this.#insert(movement, this.#session.requireCompany()),
    );
  }

  /**
   * La asignacion resuelta del hecho, escrita en la misma transaccion que el movimiento.
   *
   * Va en su propio statement y con sus propias filas porque el reparto se resuelve despues del insert:
   * primero se sabe si el hecho ya estaba —y un reintento sale sin repartir— y recien con el par
   * bloqueado se lee la existencia que decide el reparto. `transaction` se une a la del registro, asi que
   * lo escrito aca commitea con el hecho o muere con el.
   *
   * Una asignacion vacia no escribe nada: sin filas, el lector devuelve el movimiento tal como se declaro.
   */
  async insertAllocation(movement: Movement): Promise<void> {
    const allocation = movement.allocation;

    if (allocation.length === 0) {
      return;
    }

    return this.#session.transaction(undefined, async () => {
      const company = this.#session.requireCompany();
      const values = allocation.flatMap((entry) => [
        company.value,
        movement.id.value,
        entry.direction,
        entry.lotId?.value ?? null,
        entry.locationId?.value ?? null,
        entry.quantity.value,
      ]);

      await this.#session.query(
        `insert into movement_lot ${INSERT_ALLOCATION_COLUMNS} values ${allocationPlaceholders(allocation.length)}`,
        values,
      );
    });
  }

  async #insert(movement: Movement, company: CompanyId): Promise<MovementInsertion> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const { rows } = await this.#session.query<InsertedRow>(INSERT, [
        company.value,
        movement.id.value,
        movement.articleId.value,
        movement.reason,
        movement.reference,
        // El actor es un dato del hecho y `null` es un hecho del sistema: la columna no distingue
        // "no se sabe" de "no hubo", porque no hay otra respuesta que darle a la auditoria.
        movement.actorId,
        // La reserva explicita puede faltar: `null` es un hecho que no la declaro.
        movement.reservationId?.value ?? null,
        movement.origin?.value ?? null,
        declaredLot(movement, "out"),
        movement.originLocation?.value ?? null,
        movement.destination?.value ?? null,
        declaredLot(movement, "in"),
        movement.destinationLocation?.value ?? null,
        movement.quantity.value,
        // `occurred_at` es `timestamptz`: el instante viaja en UTC para que la zona del proceso que
        // escribe no lo mueva, y vuelve como `Date` con el mismo instante.
        movement.occurredAt.toISOString(),
      ]);

      if (rows.length > 0) {
        return { status: "inserted" };
      }

      const stored = await this.#movements.findById(movement.id);

      // Un conflicto sin fila guardada es el de una transaccion que se deshizo: el hecho sigue sin
      // registrar, asi que la insercion vuelve a ser de este llamado.
      if (stored !== null) {
        return { status: "alreadyRecorded", movement: stored };
      }
    }

    throw new MovementReadBackError(movement.id.value);
  }
}

/**
 * El lote **declarado** de un lado del movimiento.
 *
 * La entidad no lo guarda como campo propio: los efectos son la unica via por la que declara el lote de
 * cada almacen que toca, y por direccion hay a lo sumo uno. Un lado repartido no declara lote —se reparte
 * justamente cuando no lo nombra— y sus lotes viven en `movement_lot`, asi que la columna del movimiento
 * queda en nulo, que es lo que el hecho nombro.
 */
function declaredLot(movement: Movement, direction: "in" | "out"): string | null {
  if (movement.allocation.some((entry) => entry.direction === direction)) {
    return null;
  }

  const effect = movement.effects.find((each) => each.direction === direction);

  return effect?.lotId?.value ?? null;
}
