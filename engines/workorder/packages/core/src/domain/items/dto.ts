import type { OutputRef } from "../outputs/dto.js";
import type { Destination } from "../outputs/rules.js";

export interface ItemIdentifier {
  readonly type: string;
  readonly value: string;
}

export interface CreateItemDto {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly identifiers?: readonly ItemIdentifier[];
  readonly attributes?: Readonly<Record<string, string>>;
  /** Salida de otra orden de la que viene esta entrada. */
  readonly origin?: OutputRef;
  readonly plannedDestination?: Destination;
}
