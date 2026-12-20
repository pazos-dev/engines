import type { LocationId } from "../location/index.js";
import type { ReservationId } from "../reservation/index.js";
import { ArticleId } from "../shared/index.js";
import type { Quantity } from "../shared/value-objects/quantity.js";
import type { WarehouseId } from "../warehouse/index.js";
import type { CreateMovementDto } from "./dto.js";
import type { MovementReason } from "./reason.js";
import {
  MovementRules,
  type MovementAllocationEntry,
  type MovementKind,
  type StockApplication,
  type StockEffect,
} from "./rules.js";
import { MovementId } from "./value-objects/movement-id.js";

/**
 * Movimiento de existencia: un hecho del historial de un articulo entre almacenes.
 *
 * Entidad: cada movimiento tiene identidad propia y no se corrige; si hubo un error, se registra
 * otro que lo compensa. La cantidad es siempre positiva y la clase —entrada, salida o traslado—
 * la deduce el core a partir de los almacenes.
 *
 * El constructor solo asigna: cada dato pasa por su regla, y la regla es la que valida o falla.
 * `occurredAt` es la fecha del negocio; el movimiento no consulta si el articulo o los almacenes
 * existen, porque el dominio no tiene repositorios.
 *
 * El lote y la ubicacion no se deducen ni se reparten al construir: los declara quien registra el
 * hecho, uno por lado. Un movimiento sin lote afecta la existencia sin lote del almacen que
 * corresponda, y uno sin ubicacion, la existencia sin ubicar; si el articulo se sigue por lote lo
 * decide el catalogo.
 *
 * La salida de un articulo con lotes puede no declarar lote: ahi el motor reparte la cantidad por
 * primera entrada del lote y por ubicacion, y esa asignacion vuelve por `withAllocation` como dato, no
 * se recomputa (D5). `effects` es entonces el hecho tal como se aplico —una identidad por lote
 * alcanzado— y `applications` dice cuanto le toco a cada una; sin asignacion hay un efecto por lado
 * con la cantidad entera.
 *
 * El motivo explica el hecho y ademas lo limita: cada motivo admite ciertas direcciones, asi que
 * una venta no puede aumentar la existencia. La referencia es opaca: el core la guarda recortada y
 * no la usa para decidir nada. El actor es la identidad opaca de quien registro el hecho: `null` es
 * un hecho del sistema y no un dato que falte. La reserva es la identidad opaca de la reserva que el
 * hecho consume: `null` deja que la referencia y el par elijan la unica abierta.
 */
export class Movement {
  readonly id: MovementId;
  readonly articleId: ArticleId;
  readonly reason: MovementReason;
  readonly reference: string | null;
  readonly actorId: string | null;
  readonly reservationId: ReservationId | null;
  readonly origin: WarehouseId | null;
  readonly destination: WarehouseId | null;
  readonly originLocation: LocationId | null;
  readonly destinationLocation: LocationId | null;
  readonly kind: MovementKind;
  readonly applications: readonly StockApplication[];
  readonly effects: readonly StockEffect[];
  readonly allocation: readonly MovementAllocationEntry[];
  readonly quantity: Quantity;
  readonly occurredAt: Date;

  /** Lo que el hecho declaro, lado por lado: el reparto de la salida no se lleva el lote declarado. */
  readonly #declared: readonly StockEffect[];

  constructor(dto: CreateMovementDto, allocation: readonly MovementAllocationEntry[] = []) {
    this.id = new MovementId(dto.id);
    this.articleId = new ArticleId(dto.articleId);
    this.reason = MovementRules.reason(dto.reason);
    this.reference = MovementRules.reference(dto.reference);
    this.actorId = MovementRules.actorOrNull(dto.actorId);
    this.reservationId = MovementRules.reservationOrNull(dto.reservationId);
    this.origin = MovementRules.warehouseOrNull(dto.originWarehouseId);
    this.destination = MovementRules.warehouseOrNull(dto.destinationWarehouseId);
    this.originLocation = MovementRules.locationOrNull(dto.originLocationId);
    this.destinationLocation = MovementRules.locationOrNull(dto.destinationLocationId);
    this.quantity = MovementRules.quantity(dto.quantity);
    this.occurredAt = MovementRules.occurredAt(dto.occurredAt);

    const declared = MovementRules.effects(
      this.origin,
      this.destination,
      MovementRules.lotOrNull(dto.originLotId),
      MovementRules.lotOrNull(dto.destinationLotId),
      this.originLocation,
      this.destinationLocation,
    );

    // La clase se deduce de los lados declarados: un reparto abre un lado en varias identidades y eso
    // no lo convierte en otra clase de hecho.
    MovementRules.assertReasonDirections(declared, this.reason);
    this.kind = MovementRules.kind(declared);
    this.allocation = Object.freeze([...allocation]);
    this.applications = MovementRules.applications(declared, this.quantity, this.allocation);
    this.effects = Object.freeze(this.applications.map((application) => application.effect));
    this.#declared = declared;
    Object.freeze(this);
  }

  /**
   * Rehidratacion: la asignacion resuelta entra como dato y no se recomputa (D5).
   *
   * Devuelve un movimiento nuevo y congelado con el lado repartido abierto por identidad y la cantidad
   * que le toco a cada una. Lo que el hecho declaro sigue siendo suyo —identidad, motivo, referencia,
   * almacenes, fecha y cantidad total—, y por eso el constructor desde DTO no lleva asignacion: lo que
   * se declara y lo que se aplica son dos cosas distintas.
   */
  withAllocation(allocation: readonly MovementAllocationEntry[]): Movement {
    const declaredLot = (direction: "in" | "out"): string | null =>
      this.#declared.find((effect) => effect.direction === direction)?.lotId?.value ?? null;

    return new Movement(
      {
        id: this.id.value,
        articleId: this.articleId.value,
        reason: this.reason,
        reference: this.reference,
        actorId: this.actorId,
        reservationId: this.reservationId?.value ?? null,
        originWarehouseId: this.origin?.value ?? null,
        destinationWarehouseId: this.destination?.value ?? null,
        originLotId: declaredLot("out"),
        destinationLotId: declaredLot("in"),
        originLocationId: this.originLocation?.value ?? null,
        destinationLocationId: this.destinationLocation?.value ?? null,
        quantity: this.quantity.value,
        occurredAt: this.occurredAt,
      },
      allocation,
    );
  }

  /** Igualdad por identidad: dos movimientos con el mismo id son el mismo hecho. */
  equals(other: Movement): boolean {
    return this.id.equals(other.id);
  }
}
