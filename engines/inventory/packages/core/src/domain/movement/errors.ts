import { DomainError } from "../shared/errors/domain-error.js";
import { MOVEMENT_REASONS } from "./reason.js";

/**
 * Raiz de los errores del agregado movimiento.
 *
 * DomainError -> MovementError, con un metodo estatico por caso. La clase del movimiento no
 * aparece aca porque no se declara: se deduce, y lo que puede fallar son los almacenes, la
 * cantidad, la fecha o la identidad.
 */
export class MovementError extends DomainError {
  static invalidId(message = "movement id must be a non-empty string"): MovementError {
    return new MovementError(message, "InvalidMovementIdError");
  }

  static invalidQuantity(message = "movement quantity must be a positive integer"): MovementError {
    return new MovementError(message, "InvalidMovementQuantityError");
  }

  static invalidOccurredAt(message = "occurredAt must be a valid Date"): MovementError {
    return new MovementError(message, "InvalidMovementOccurredAtError");
  }

  static missingWarehouse(
    message = "a movement needs an origin warehouse, a destination warehouse, or both",
  ): MovementError {
    return new MovementError(message, "InvalidMovementWarehousesError");
  }

  static selfTransfer(
    message = "a transfer needs an origin warehouse different from its destination",
  ): MovementError {
    return new MovementError(message, "InvalidMovementSelfTransferError");
  }

  static invalidReason(
    message = `movement reason must be one of: ${MOVEMENT_REASONS.join(", ")}`,
  ): MovementError {
    return new MovementError(message, "InvalidMovementReasonError");
  }

  static invalidReference(
    message = "movement reference must be a non-empty string or null",
  ): MovementError {
    return new MovementError(message, "InvalidMovementReferenceError");
  }

  /**
   * El actor del hecho no es una identidad.
   *
   * Omitirlo es un hecho del sistema y no un error: quien no sabe quien lo hizo no tiene por que
   * inventarlo. Presente, tiene que ser texto —una identidad opaca que el inventario no interpreta—.
   */
  static invalidActor(
    message = "movement actor must be a non-empty string or null",
  ): MovementError {
    return new MovementError(message, "InvalidMovementActorError");
  }

  /** La reserva que el hecho nombra tiene que ser una identidad valida, no un texto en blanco. */
  static invalidReservation(
    message = "movement reservation must be a non-empty string or null",
  ): MovementError {
    return new MovementError(message, "InvalidMovementReservationError");
  }

  /**
   * Falta el lote de una entrada.
   *
   * Solo la entrada lo exige: crear existencia nueva bajo un lote es nombrar el lote. La salida de un
   * articulo con lotes puede omitirlo y el motor la reparte por primera entrada.
   */
  static lotRequired(
    message = "the article requires a lot on every effect of the movement",
  ): MovementError {
    return new MovementError(message, "MovementLotRequiredError");
  }

  static lotNotAllowed(
    message = "the article does not accept lots, so the movement cannot declare one",
  ): MovementError {
    return new MovementError(message, "MovementLotNotAllowedError");
  }

  /**
   * El lote que el movimiento nombra no existe en el catalogo.
   *
   * Como el articulo desconocido, no es una regla del movimiento: la deduce el caso de uso, que es el
   * unico que puede preguntar por el catalogo. Un lote sin maestro no tiene articulo ni almacen, asi
   * que no hay existencia que pueda sostener.
   */
  static unknownLot(lotId: string): MovementError {
    return new MovementError(
      `the movement lot ${lotId} is not in the lot catalog`,
      "UnknownMovementLotError",
    );
  }

  /**
   * El lote existe, pero es de otro articulo.
   *
   * Los dos articulos van en el mensaje porque el rechazo solo se entiende con ellos: el lote pertenece
   * a uno y el movimiento lo nombra para el otro.
   */
  static lotArticleMismatch(
    lotId: string,
    ownerArticleId: string,
    articleId: string,
  ): MovementError {
    return new MovementError(
      `the movement lot ${lotId} belongs to article ${ownerArticleId}, not to article ${articleId}`,
      "MovementLotArticleMismatchError",
    );
  }

  /**
   * El lote esta cerrado: no admite movimientos nuevos, de ninguna clase.
   *
   * La fecha de cierre no arregla nada —un movimiento se registra hoy, no en la fecha del cierre—,
   * asi que el mensaje solo dice cual es el lote.
   */
  static lotClosed(lotId: string): MovementError {
    return new MovementError(
      `the movement lot ${lotId} is closed and accepts no new movements`,
      "MovementLotClosedError",
    );
  }

  /**
   * La entrada recibiria el lote en un almacen distinto del que lo vio nacer.
   *
   * Vale solo para la entrada —origen nulo—: un traslado mueve el lote entre almacenes y es
   * justamente lo que hace. Los dos almacenes van en el mensaje porque el rechazo es la diferencia
   * entre ellos.
   */
  static lotNotInWarehouse(
    lotId: string,
    lotWarehouseId: string,
    warehouseId: string,
  ): MovementError {
    return new MovementError(
      `the movement lot ${lotId} was born in warehouse ${lotWarehouseId}, so it cannot enter warehouse ${warehouseId}`,
      "MovementLotNotInWarehouseError",
    );
  }

  static reasonDirectionMismatch(
    message = "the movement reason does not allow the direction of its effects",
  ): MovementError {
    return new MovementError(message, "MovementReasonDirectionMismatchError");
  }

  /**
   * El articulo no existe en el catalogo.
   *
   * No es una regla del movimiento: la deduce el caso de uso, que es el unico que puede preguntar
   * por el catalogo. Vive aca porque el hecho fallido es un movimiento, y quien atrapa
   * `MovementError` no necesita conocer una clase mas.
   */
  static unknownArticle(message = "the movement article does not exist"): MovementError {
    return new MovementError(message, "UnknownMovementArticleError");
  }

  /**
   * La ubicacion del efecto no pertenece al almacen del efecto.
   *
   * Cubre las dos caras de lo mismo: una ubicacion que no existe y una que existe en otro almacen.
   * El directorio responde una sola pregunta —si esa ubicacion esta en ese almacen— y desde aca no
   * hay forma de distinguir el motivo sin inventar una respuesta que el puerto no da.
   */
  static locationNotInWarehouse(locationId: string, warehouseId: string): MovementError {
    return new MovementError(
      `the movement location ${locationId} does not belong to warehouse ${warehouseId}`,
      "MovementLocationNotInWarehouseError",
    );
  }
}
