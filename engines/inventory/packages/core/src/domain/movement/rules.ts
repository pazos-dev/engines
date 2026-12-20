import type { LocationId } from "../location/index.js";
import { ReservationId } from "../reservation/index.js";
import { Quantity } from "../shared/value-objects/quantity.js";
import { DateRules } from "../shared/rules/date.js";
import { NumberRules } from "../shared/rules/number.js";
import { TextRules } from "../shared/rules/text.js";
import type { Stock } from "../stock/index.js";
import { StockRules } from "../stock/rules.js";
import type { LotId } from "../stock/value-objects/lot-id.js";
import { WarehouseId } from "../warehouse/index.js";
import { MovementError } from "./errors.js";
import { MOVEMENT_REASONS, REASON_DIRECTIONS, type MovementReason } from "./reason.js";

/**
 * Reglas del movimiento.
 *
 * La clase no se declara: se deduce de los almacenes. Solo destino es una entrada, solo origen es
 * una salida y los dos son un traslado; sin ninguno no hay movimiento.
 */
export class MovementRules {
  private constructor() {}

  static readonly KINDS = ["inbound", "outbound", "transfer"] as const;

  /** Almacen presente o ausente: un identificador vacio falla como identificador invalido. */
  static warehouseOrNull(value: string | null | undefined): WarehouseId | null {
    return value === null || value === undefined ? null : new WarehouseId(value);
  }

  /** Lote declarado o sin lote: el lote es opcional y `null` es un valor, no una ausencia. */
  static lotOrNull(value: string | null | undefined): LotId | null {
    return StockRules.lotOrNull(value);
  }

  /** Ubicacion declarada o sin ubicar: misma regla que el lote, un valor mas de la identidad. */
  static locationOrNull(value: string | null | undefined): LocationId | null {
    return StockRules.locationOrNull(value);
  }

  /** La cantidad siempre es positiva: el sentido ya lo dicen los almacenes. */
  static quantity(value: number): Quantity {
    if (!NumberRules.isPositiveInteger(value)) {
      throw MovementError.invalidQuantity();
    }

    return new Quantity(value);
  }

  /** La fecha del negocio la aporta quien registra el hecho; el dominio no lee el reloj. */
  static occurredAt(value: Date): Date {
    if (!DateRules.isValidDate(value)) {
      throw MovementError.invalidOccurredAt();
    }

    return value;
  }

  /** El motivo sale del vocabulario del producto: cualquier otro texto no es un hecho conocido. */
  static reason(value: string): MovementReason {
    const known = MOVEMENT_REASONS.find((reason) => reason === value);

    if (known === undefined) {
      throw MovementError.invalidReason();
    }

    return known;
  }

  /**
   * Referencia opaca que aporta quien registra el hecho: remito, factura, orden.
   *
   * Ausente es `null`, porque no todo hecho tiene un documento detras; el core no la interpreta ni
   * la usa para decidir nada. Presente es texto, recortado como toda identidad de este dominio.
   */
  static reference(value: string | null | undefined): string | null {
    if (value === null || value === undefined) {
      return null;
    }

    if (!TextRules.isNonEmptyText(value)) {
      throw MovementError.invalidReference();
    }

    return TextRules.normalizeText(value);
  }

  /**
   * Identidad opaca de quien registro el hecho.
   *
   * Ausente es `null` y significa un hecho del sistema, sin actor conocido: no todo hecho lo tiene y
   * exigirlo romperia cada punto de registro. Presente es texto recortado, como toda identidad de este
   * dominio; que signifique algo es de `identity` y el inventario no lo interpreta.
   */
  static actorOrNull(value: string | null | undefined): string | null {
    if (value === null || value === undefined) {
      return null;
    }

    if (!TextRules.isNonEmptyText(value)) {
      throw MovementError.invalidActor();
    }

    return TextRules.normalizeText(value);
  }

  /**
   * Reserva abierta que el hecho nombra para consumir.
   *
   * Ausente es `null`: la referencia y el par deciden la unica candidata. Presente tiene que ser una
   * identidad valida y recortada, como toda identidad opaca de este dominio.
   */
  static reservationOrNull(value: string | null | undefined): ReservationId | null {
    if (value === null || value === undefined) {
      return null;
    }

    if (!TextRules.isNonEmptyText(value)) {
      throw MovementError.invalidReservation();
    }

    return new ReservationId(value);
  }

  static kind(effects: readonly StockEffect[]): MovementKind {
    const [first, second] = effects;

    if (first === undefined) {
      throw MovementError.missingWarehouse();
    }

    if (second !== undefined) {
      return "transfer";
    }

    return first.direction === "in" ? "inbound" : "outbound";
  }

  /** El efecto sobre la existencia: el sentido lo dice el efecto, no quien lo aplica. */
  static applyTo(effect: StockEffect, stock: Stock, quantity: Quantity): Stock {
    return effect.direction === "in" ? stock.increase(quantity) : stock.decrease(quantity);
  }

  /**
   * El efecto, en orden: primero lo que sale, despues lo que entra. De aca se clasifica la clase.
   *
   * Cada efecto lleva el lote y la ubicacion de su almacen: los dos son parte de la identidad de la
   * existencia que toca, asi que dos movimientos del mismo articulo en el mismo almacen pueden
   * afectar existencias distintas. Quien registra el hecho los declara; aca no se reparte nada.
   */
  static effects(
    origin: WarehouseId | null,
    destination: WarehouseId | null,
    originLot: LotId | null,
    destinationLot: LotId | null,
    originLocation: LocationId | null,
    destinationLocation: LocationId | null,
  ): readonly StockEffect[] {
    if (origin === null && destination === null) {
      throw MovementError.missingWarehouse();
    }

    // Un lote o una ubicacion sin su almacen no describen ninguna existencia: el almacen identifica.
    if (
      (origin === null && (originLot !== null || originLocation !== null)) ||
      (destination === null && (destinationLot !== null || destinationLocation !== null))
    ) {
      throw MovementError.missingWarehouse();
    }

    // Mover entre dos lotes o dos ubicaciones del mismo almacen si es un movimiento: la identidad
    // completa es almacen + lote + ubicacion, y solo repetirla entera no mueve nada.
    if (
      origin !== null &&
      destination !== null &&
      origin.equals(destination) &&
      StockRules.sameLot(originLot, destinationLot) &&
      StockRules.sameLocation(originLocation, destinationLocation)
    ) {
      throw MovementError.selfTransfer();
    }

    const effects: StockEffect[] = [];
    if (origin !== null) {
      effects.push(
        Object.freeze({
          warehouseId: origin,
          lotId: originLot,
          locationId: originLocation,
          direction: "out",
        } as const),
      );
    }
    if (destination !== null) {
      effects.push(
        Object.freeze({
          warehouseId: destination,
          lotId: destinationLot,
          locationId: destinationLocation,
          direction: "in",
        } as const),
      );
    }

    return Object.freeze(effects);
  }

  /** El motivo manda el sentido: una venta no puede meter existencia, una compra no puede sacarla. */
  static assertReasonDirections(effects: readonly StockEffect[], reason: MovementReason): void {
    const allowed = REASON_DIRECTIONS[reason];

    if (allowed === "both") {
      return;
    }

    if (effects.some((effect) => effect.direction !== allowed)) {
      throw MovementError.reasonDirectionMismatch();
    }
  }

  /**
   * La politica del articulo decide si el hecho declara lote.
   *
   * La entrada lo exige: crear existencia nueva bajo un lote es nombrar el lote. La salida puede
   * omitirlo, y entonces el motor reparte la cantidad por primera entrada del lote y por ubicacion
   * (`allocateOutbound`); el caso de uso es el unico que puede repartir, porque necesita la existencia
   * guardada. Si no se sigue por lote, declararlo apuntaria a una existencia que no existe.
   */
  static assertLotPolicy(effects: readonly StockEffect[], policy: LotPolicy): void {
    if (policy === "required") {
      if (effects.some((effect) => effect.direction === "in" && effect.lotId === null)) {
        throw MovementError.lotRequired();
      }

      return;
    }

    if (effects.some((effect) => effect.lotId !== null)) {
      throw MovementError.lotNotAllowed();
    }
  }

  /**
   * Lo que el movimiento aplica a la existencia, en orden: un efecto por identidad y la cantidad que le
   * toca.
   *
   * Sin asignacion, cada efecto declarado lleva la cantidad entera del hecho. Con asignacion, el lado
   * repartido se abre en una identidad por entrada —el almacen lo sigue diciendo el efecto declarado— y
   * la cantidad es la que el reparto ya resolvio como dato (D5). Ni se reparte aca ni se consulta el
   * orden de llegada: la asignacion entra entera o no entra.
   */
  static applications(
    effects: readonly StockEffect[],
    quantity: Quantity,
    allocation: readonly MovementAllocationEntry[],
  ): readonly StockApplication[] {
    if (allocation.length === 0) {
      return Object.freeze(effects.map((effect) => Object.freeze({ effect, quantity })));
    }

    MovementRules.assertAllocation(effects, quantity, allocation);

    const applications: StockApplication[] = [];

    for (const effect of effects) {
      const entries = allocation.filter((entry) => entry.direction === effect.direction);

      if (entries.length === 0) {
        applications.push(Object.freeze({ effect, quantity }));
        continue;
      }

      for (const entry of entries) {
        applications.push(
          Object.freeze({
            effect: Object.freeze({
              warehouseId: effect.warehouseId,
              lotId: entry.lotId,
              locationId: entry.locationId,
              direction: effect.direction,
            } as const),
            quantity: entry.quantity,
          }),
        );
      }
    }

    return Object.freeze(applications);
  }

  /**
   * La asignacion resuelta tiene que describir el mismo hecho: un lado que el movimiento no tiene no se
   * puede repartir, y la parte de un lado suma la cantidad del hecho.
   *
   * Lo segundo no es cosmetico: aplicar un reparto que no suma dejaria una existencia que el historial
   * no puede explicar, ni al aplicar ni al reconstruir.
   */
  private static assertAllocation(
    effects: readonly StockEffect[],
    quantity: Quantity,
    allocation: readonly MovementAllocationEntry[],
  ): void {
    const declared = new Set(effects.map((effect) => effect.direction));
    const totals = new Map<"in" | "out", number>([
      ["in", 0],
      ["out", 0],
    ]);

    for (const entry of allocation) {
      if (!declared.has(entry.direction)) {
        throw MovementError.missingWarehouse(
          "the movement allocation names a side the movement does not have",
        );
      }

      totals.set(entry.direction, (totals.get(entry.direction) ?? 0) + entry.quantity.value);
    }

    for (const total of totals.values()) {
      if (total !== 0 && total !== quantity.value) {
        throw MovementError.invalidQuantity(
          "the movement allocation does not add up to the movement quantity",
        );
      }
    }
  }
}

export type MovementKind = (typeof MovementRules.KINDS)[number];

/** Politica de lote del articulo: el catalogo dice si el hecho tiene que declarar lote. */
export type LotPolicy = "none" | "required";

export interface StockEffect {
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
  readonly locationId: LocationId | null;
  readonly direction: "in" | "out";
}

/** Un efecto y la cantidad que el movimiento le aplica: la existencia se mueve con los dos. */
export interface StockApplication {
  readonly effect: StockEffect;
  readonly quantity: Quantity;
}

/**
 * Una entrada del reparto resuelto: la identidad que recibe la cantidad, en el lado del hecho.
 *
 * Lleva el lado porque es lo que el historial guarda —una fila por identidad y por lado— y el almacen
 * no, porque ya lo dice el efecto declarado de ese lado.
 */
export interface MovementAllocationEntry {
  readonly direction: "in" | "out";
  readonly lotId: LotId | null;
  readonly locationId: LocationId | null;
  readonly quantity: Quantity;
}
