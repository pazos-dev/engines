import {
  ReservationId,
  type Reservation,
  type ReservationInsertion,
  type ReservationStatus,
  type ReservationWriter,
} from "@pazos-dev/inventory-core";

import type { PgSession } from "../pg/index.js";
import { PgReservationReader } from "./pg-reservation-reader.js";

/** Estados de origen que cada destino acepta en la escritura condicional de estado. */
function allowedSources(status: ReservationStatus): readonly ReservationStatus[] {
  switch (status) {
    case "confirmed":
      return ["active"];
    case "consumed":
    case "released":
      return ["active", "confirmed"];
    case "expired":
      return ["active"];
    default:
      return [];
  }
}

/**
 * Escritura de reservas.
 *
 * La idempotencia la decide el constraint de la clave primaria, no una lectura previa: dos altas
 * del mismo id no pueden pasar las dos, ni siquiera si llegan a la vez.
 */
export class PgReservationWriter implements ReservationWriter {
  readonly #session: PgSession;
  readonly #reader: PgReservationReader;

  constructor(session: PgSession) {
    this.#session = session;
    this.#reader = new PgReservationReader(session);
  }

  async insert(reservation: Reservation): Promise<ReservationInsertion> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<{ id: string }>(
      `insert into reservation (company_id, id, article_id, warehouse_id, lot_id, location_id, quantity, remaining_quantity, status, reference, expires_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        on conflict (company_id, id) do nothing
        returning id`,
      [
        company.value,
        reservation.id.value,
        reservation.articleId.value,
        reservation.warehouseId.value,
        reservation.lotId?.value ?? null,
        reservation.locationId?.value ?? null,
        reservation.quantity.value,
        reservation.remainingQuantity.value,
        reservation.status,
        reservation.reference,
        reservation.expiresAt,
      ],
    );

    if (rows.length > 0) {
      return { status: "inserted" };
    }

    // El choque de identidad no es un error: la reserva que ya estaba es la respuesta. Se lee
    // despues del choque, nunca antes de escribir.
    const stored = await this.#reader.findById(reservation.id);

    if (stored === null) {
      throw new Error(
        `the reservation ${reservation.id.value} was taken and then removed by another transaction`,
      );
    }

    return { status: "idTaken", reservation: stored };
  }

  /**
   * La escritura condicional de estado: solo mueve una fila cuyo estado guardado sea un origen
   * permitido para el destino; consumed y released zeroean la restante, expired conserva lo retenido.
   */
  async updateStatus(id: ReservationId, status: ReservationStatus): Promise<boolean> {
    const company = this.#session.requireCompany();
    const sources = allowedSources(status);

    if (sources.length === 0) {
      return false;
    }

    const closes = status === "consumed" || status === "released";
    const { rowCount } = await this.#session.query(
      (closes
        ? "update reservation set status = $3, remaining_quantity = 0 "
        : "update reservation set status = $3 ") +
        "where company_id = $1 and id = $2 and status = any($4::text[])",
      [company.value, id.value, status, sources],
    );

    return rowCount !== null && rowCount > 0;
  }

  /**
   * Consumo en una sola escritura condicional: resta unidades solo si la reserva esta abierta y
   * alcanza, y la cierra cuando la restante llega a cero.
   *
   * Una cantidad no positiva o fraccionaria no toca ninguna fila: sin la guarda, restar un negativo
   * aumentaria la restante. La misma condicion viaja en el `where` para que la base tampoco pueda
   * aplicar una cantidad invalida.
   */
  async consume(id: ReservationId, quantity: number): Promise<boolean> {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      return false;
    }

    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<{ id: string }>(
      "update reservation " +
        "set remaining_quantity = remaining_quantity - $3, " +
        "status = case when remaining_quantity = $3 then 'consumed' else status end " +
        "where company_id = $1 and id = $2 " +
        "and status in ('active', 'confirmed') " +
        "and $3 > 0 " +
        "and remaining_quantity >= $3 " +
        "returning id",
      [company.value, id.value, quantity],
    );

    return rows.length > 0;
  }

  /**
   * El barrido, en una sola escritura: la condicion de la transicion —activa y vencida— vive en el
   * `where`, asi que una reserva que otra transaccion consumio en el medio queda intocada y no hay
   * ventana entre leer y escribir. Responde los ids que pasaron a `expired`, para que quien barre
   * sepa exactamente que barrido. No reescribe la cantidad restante: la vencida conserva lo retenido.
   */
  async expireDue(now: Date): Promise<readonly ReservationId[]> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<{ id: string }>(
      "update reservation set status = 'expired' " +
        "where company_id = $1 and status = 'active' and expires_at <= $2 returning id",
      [company.value, now.toISOString()],
    );

    return rows.map((row) => new ReservationId(row.id));
  }
}
