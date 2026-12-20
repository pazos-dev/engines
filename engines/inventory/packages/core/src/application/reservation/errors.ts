import type { ReservationId } from "../../domain/reservation/index.js";
import type { StockPair } from "../stock/index.js";
import { ApplicationError } from "../shared/errors/application-error.js";

/**
 * La cantidad pedida supera lo disponible del par articulo + almacen.
 *
 * Lo decide el caso de uso y no el dominio porque lo disponible no es un dato del agregado: sale de
 * la existencia fisica menos las reservas activas, y las dos cosas se leen por puertos. Lleva el par
 * y los numeros para que quien atrapa el error sepa cuanto hay y cuanto se pidio sin volver a
 * preguntar.
 */
export class InsufficientAvailableStockError extends ApplicationError {
  readonly pair: StockPair;
  readonly available: number;
  readonly requested: number;

  private constructor(
    message: string,
    name: string,
    pair: StockPair,
    available: number,
    requested: number,
  ) {
    super(message, name);
    this.pair = pair;
    this.available = available;
    this.requested = requested;
  }

  static exceeds(
    pair: StockPair,
    available: number,
    requested: number,
  ): InsufficientAvailableStockError {
    return new InsufficientAvailableStockError(
      `insufficient available stock for the article ${pair.articleId.value} in the warehouse ${pair.warehouseId.value}: available ${available}, requested ${requested}`,
      "InsufficientAvailableStockError",
      pair,
      available,
      requested,
    );
  }
}

/**
 * La escrita condicional del consumo no movio la reserva: entre la lectura y la escritura otra
 * transicion la cerro o le quito unidades. El movimiento no se aplica en silencio.
 */
export class ReservationConsumptionConflictError extends ApplicationError {
  readonly reservationId: ReservationId;
  readonly requested: number;

  private constructor(message: string, reservationId: ReservationId, requested: number) {
    super(message, "ReservationConsumptionConflictError");
    this.reservationId = reservationId;
    this.requested = requested;
  }

  static lostRace(
    reservationId: ReservationId,
    requested: number,
  ): ReservationConsumptionConflictError {
    return new ReservationConsumptionConflictError(
      `the reservation ${reservationId.value} could not consume ${requested} units: another transition changed it`,
      reservationId,
      requested,
    );
  }
}
