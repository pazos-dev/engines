import type { Decimal } from "@pazos-dev/money";
import type { OutputRef } from "../outputs/dto.js";
import type { MaterialFactKind } from "./rules.js";

/** Material opaco con su cantidad y unidad: lo previsto, o el consumo neto de una linea. */
export interface MaterialQuantity {
  readonly materialRef: string;
  readonly quantity: Decimal;
  readonly unit: string;
}

export interface CreateMaterialFactDto extends MaterialQuantity {
  readonly id: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly kind: MaterialFactKind;
  readonly actorId: string;
  readonly recordedAt: Date;
  /** Consumo que revierte un `returned` o un `rejected` (S36). */
  readonly reversesFactId?: string;
  /** Salida de otra orden de la que viene el material. */
  readonly origin?: OutputRef;
}
