import type { ItemIdentifier } from "../items/dto.js";
import type { Destination } from "./rules.js";

/** Referencia encadenada a la salida de otra orden (R3). */
export interface OutputRef {
  readonly orderId: string;
  readonly outputId: string;
}

/** Destino real de una cosa; `at` en milisegundos de epoca. */
export interface DestinationRecord {
  readonly kind: Destination;
  readonly reason?: string;
  readonly at: number;
  readonly actorId: string;
}

export interface CreateOutputDto {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly description: string;
  readonly identifiers?: readonly ItemIdentifier[];
  readonly attributes?: Readonly<Record<string, string>>;
  /** Entradas de las que proviene; ninguna si es algo nuevo. */
  readonly itemIds?: readonly string[];
  /**
   * true si la salida ES el equipo de sus entradas, false si es una parte o un subproducto (S35).
   * Obligatorio con entradas de origen; sin ellas no puede reemplazar nada.
   */
  readonly replacesItem?: boolean;
  readonly plannedDestination: Destination;
}
