import { DomainError } from "../shared/errors/domain-error.js";
import type { ReservationStatus } from "./status.js";

/**
 * Raiz de los errores del agregado reserva.
 *
 * Misma jerarquia que el resto: DomainError -> ReservationError, con un metodo estatico por caso.
 */
export class ReservationError extends DomainError {
  static invalidId(message = "reservation id must be a non-empty string"): ReservationError {
    return new ReservationError(message, "InvalidReservationIdError");
  }

  /** La cantidad reservada es positiva: reservar cero o menos no compromete nada. */
  static invalidQuantity(
    message = "reservation quantity must be a positive integer",
  ): ReservationError {
    return new ReservationError(message, "InvalidReservationQuantityError");
  }

  static invalidReference(
    message = "reservation reference must be a non-empty string",
  ): ReservationError {
    return new ReservationError(message, "InvalidReservationReferenceError");
  }

  /** `null` es "no vence"; una fecha que no es fecha no puede ser un vencimiento. */
  static invalidExpiresAt(
    message = "reservation expiresAt must be a valid date or null",
  ): ReservationError {
    return new ReservationError(message, "InvalidReservationExpiresAtError");
  }

  static invalidStatus(message = "reservation status is not a known status"): ReservationError {
    return new ReservationError(message, "InvalidReservationStatusError");
  }

  /**
   * La cantidad restante solo tiene sentido en una reserva abierta y no puede superar la cantidad
   * reservada; una cerrada ya no retiene nada.
   */
  static invalidRemainingQuantity(
    message = "reservation remaining quantity must be a positive integer no greater than its quantity",
  ): ReservationError {
    return new ReservationError(message, "InvalidReservationRemainingQuantityError");
  }

  /** Consumir mas unidades de las que quedan comprometidas agotaria una reserva que no las tiene. */
  static remainingExceeded(remaining: number, requested: number): ReservationError {
    return new ReservationError(
      `the reservation has ${remaining} units remaining, not ${requested}`,
      "ReservationRemainingExceededError",
    );
  }

  /** El mensaje nombra los dos extremos: quien la atrapa sabe de donde a donde se intento mover. */
  static invalidTransition(from: ReservationStatus, to: ReservationStatus): ReservationError {
    return new ReservationError(
      `a reservation cannot move from ${from} to ${to}`,
      "InvalidReservationTransitionError",
    );
  }

  /**
   * El lote que la reserva nombra no esta en el maestro.
   *
   * Lo decide el caso de uso y no el dominio porque el maestro del lote es de otro modulo: la
   * reserva guarda el lote como clave opaca y quien la crea pregunta.
   */
  static unknownLot(lotId: string): ReservationError {
    return new ReservationError(
      `the reservation lot ${lotId} is not in the lot catalog`,
      "UnknownReservationLotError",
    );
  }

  /**
   * El lote existe, pero es de otro articulo.
   *
   * Los dos articulos van en el mensaje porque el rechazo solo se entiende con ellos: el lote
   * pertenece a uno y la reserva lo nombra para el otro.
   */
  static lotArticleMismatch(
    lotId: string,
    ownerArticleId: string,
    articleId: string,
  ): ReservationError {
    return new ReservationError(
      `the reservation lot ${lotId} belongs to article ${ownerArticleId}, not to article ${articleId}`,
      "ReservationLotArticleMismatchError",
    );
  }

  /** Un lote cerrado no admite reservas nuevas: el stock que queda ya tiene dueno. */
  static lotClosed(lotId: string): ReservationError {
    return new ReservationError(
      `the reservation lot ${lotId} is closed and accepts no new reservations`,
      "ReservationLotClosedError",
    );
  }
}
