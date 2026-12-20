import {
  Reservation,
  ReservationError,
  ReservationId,
  type CreateReservationDto,
  type ReservationStatus,
} from "../../domain/reservation/index.js";
import type { LotCatalog, UnitOfWork } from "../movement/index.js";
import { totalQuantity, totalRemainingQuantity } from "../shared/quantity-total.js";
import type { StockPair, StockRepository } from "../stock/index.js";
import { InsufficientAvailableStockError } from "./errors.js";
import type { ReservationReader, ReservationWriter } from "./ports.js";

/**
 * El lote que la reserva nombra tiene que existir, ser del articulo del par y estar abierto.
 *
 * Lo pregunta quien reserva y no el dominio, por la misma razon que el registro de un movimiento: el
 * maestro del lote es de otro modulo y el dominio no tiene repositorios. El almacen de nacimiento no
 * se mira: la reserva es del par articulo + almacen y el lote pudo llegar a ese almacen por traslado.
 * Una reserva sin lote no consulta el maestro, porque `null` es "cualquier lote".
 *
 * Va adentro de la unidad de trabajo, despues del read-back del reintento y antes de medir la
 * disponible: un lote que no sirve no tiene por que costar dos lecturas de existencias, y la respuesta
 * del maestro y la escritura tienen que ser el mismo instante —un lote puede cerrarse entre las dos—.
 */
async function assertLot(lots: LotCatalog, reservation: Reservation): Promise<void> {
  if (reservation.lotId === null) {
    return;
  }

  const facts = await lots.describe(reservation.lotId);

  if (facts === null) {
    throw ReservationError.unknownLot(reservation.lotId.value);
  }

  if (!facts.articleId.equals(reservation.articleId)) {
    throw ReservationError.lotArticleMismatch(
      reservation.lotId.value,
      facts.articleId.value,
      reservation.articleId.value,
    );
  }

  if (facts.closedAt !== null) {
    throw ReservationError.lotClosed(reservation.lotId.value);
  }
}

export class ReservationCommands {
  private constructor() {}

  /**
   * Reserva existencia del par articulo + almacen y devuelve la reserva guardada.
   *
   * La disponible se calcula aca y no en el dominio: es la existencia fisica del par menos lo que
   * las reservas abiertas ya comprometieron —su cantidad restante—, y las dos cosas se leen por
   * puertos. Se leen una sola vez cada una —`findByPairs` y `findActiveFor`—, primero la fisica y
   * despues lo reservado, y la escritura ocurre recien cuando la cantidad entra en la disponible.
   *
   * El par se bloquea con `lockByPairs` antes del read-back y de la disponible: un reintento espera
   * al alta en curso y la lee commiteada, y dos altas sobre la ultima unidad se serializan ahi.
   *
   * El alta entera —el bloqueo, el read-back del reintento, la validacion del lote, las dos lecturas
   * y la escritura— corre adentro de la unidad de trabajo: el lote puede cerrarse entre la
   * validacion y la escritura, y sin la transaccion la reserva quedaria adentro de un lote que ya se
   * cerro. El reintento sale por read-back adentro de la misma unidad y sin consultar el maestro,
   * porque la reserva guardada es la respuesta y no hay nada que validar de nuevo.
   */
  static async reserve(
    unitOfWork: UnitOfWork,
    stocks: StockRepository,
    lots: LotCatalog,
    reservations: ReservationReader,
    writer: ReservationWriter,
    dto: CreateReservationDto,
  ): Promise<Reservation> {
    // Construir primero valida ids, cantidad, referencia y vencimiento: un DTO invalido no llega a un puerto.
    const reservation = new Reservation(dto);
    const pair: StockPair = {
      articleId: reservation.articleId,
      warehouseId: reservation.warehouseId,
    };

    return unitOfWork.run(async () => {
      // El bloqueo va primero para que el reintento del mismo id lea la reserva ya commiteada.
      await stocks.lockByPairs([pair]);

      // Reintento del mismo alta: la respuesta es la reserva que ya existe. Medir la disponible aca
      // volveria a contar esta misma reserva y el reintento de una operacion exitosa fallaria.
      const stored = await reservations.findById(reservation.id);
      if (stored !== null) {
        return stored;
      }

      await assertLot(lots, reservation);

      const physical = totalQuantity(await stocks.findByPairs([pair])).value;
      const reserved = totalRemainingQuantity(await reservations.findActiveFor([pair])).value;
      const available = physical - reserved;

      if (reservation.quantity.value > available) {
        throw InsufficientAvailableStockError.exceeds(pair, available, reservation.quantity.value);
      }

      const insertion = await writer.insert(reservation);

      // Repetir el alta no es un hecho nuevo: la reserva que existe es la que ya estaba guardada.
      return insertion.status === "idTaken" ? insertion.reservation : reservation;
    });
  }

  /** Libera una reserva abierta. Responde si habia una reserva con ese id. */
  static async release(
    unitOfWork: UnitOfWork,
    reservations: ReservationReader,
    writer: ReservationWriter,
    id: string,
  ): Promise<boolean> {
    return ReservationCommands.moveTo(unitOfWork, reservations, writer, id, "released");
  }

  /** Consume una reserva abierta: la existencia comprometida pasa a ser salida. */
  static async consume(
    unitOfWork: UnitOfWork,
    reservations: ReservationReader,
    writer: ReservationWriter,
    id: string,
  ): Promise<boolean> {
    return ReservationCommands.moveTo(unitOfWork, reservations, writer, id, "consumed");
  }

  /**
   * Confirma una reserva activa: sigue reteniendo existencia y sale del barrido.
   *
   * Es idempotente sobre una reserva ya confirmada y falla con transicion invalida sobre un estado
   * terminal. Un id desconocido responde `false`.
   */
  static async confirm(
    unitOfWork: UnitOfWork,
    reservations: ReservationReader,
    writer: ReservationWriter,
    id: string,
  ): Promise<boolean> {
    return ReservationCommands.moveTo(unitOfWork, reservations, writer, id, "confirmed");
  }

  /**
   * Barre las reservas vencidas: las que ya cumplieron su fecha pasan a `expired` y responde sus ids.
   *
   * `now` lo aporta quien llama —el dominio no lee el reloj—, asi que el mismo instante se puede
   * repetir y el barrido es idempotente: la segunda corrida no encuentra ninguna activa vencida y
   * responde vacio. La escritura es una sola y condicional —`active -> expired` en el `where`—: leer
   * y despues escribir dejaba una ventana en la que otra transaccion consumia la reserva y el barrido
   * pisaba su estado terminal.
   */
  static async sweepExpired(
    writer: ReservationWriter,
    now: Date,
  ): Promise<readonly ReservationId[]> {
    return writer.expireDue(now);
  }

  /**
   * Lee la reserva, la mueve con la regla del agregado y pide la escritura, todo en una unidad.
   *
   * La ausencia es una respuesta —`false`: no hubo fila que actualizar— y la transicion invalida
   * falla como error de dominio antes de escribir: una reserva liberada no se consume.
   */
  private static async moveTo(
    unitOfWork: UnitOfWork,
    reservations: ReservationReader,
    writer: ReservationWriter,
    id: string,
    status: ReservationStatus,
  ): Promise<boolean> {
    const reservationId = new ReservationId(id);

    return unitOfWork.run(async () => {
      while (true) {
        const reservation = await reservations.findById(reservationId);

        if (reservation === null) {
          return false;
        }

        // Reintento de una operacion ya hecha: el estado pedido es la respuesta, no un error. La regla
        // del agregado sigue decidiendo cuando el estado es otro.
        if (reservation.status === status) {
          return true;
        }

        const moved = reservation.withStatus(status);

        // Si la escritura condicional perdio, se relee: el estado real decide y el ciclo termina.
        if (await writer.updateStatus(moved.id, moved.status)) {
          return true;
        }
      }
    });
  }
}
