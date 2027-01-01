import type { Decimal } from "@pazos-dev/money";
import type { MaterialFactKind, OutputRef } from "../../domain/index.js";
import type { LineInput, OrderChangeResult } from "../orders/dto.js";

export type RecordMaterialFactInput = LineInput & {
  readonly factId: string;
  readonly kind: MaterialFactKind;
  readonly materialRef: string;
  readonly quantity: Decimal;
  readonly unit: string;
  readonly origin?: OutputRef;
};

export interface MaterialFactDto {
  readonly factId: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly kind: MaterialFactKind;
  readonly materialRef: string;
  readonly quantity: string;
  readonly unit: string;
  readonly actorId: string;
  readonly recordedAt: string;
  readonly origin?: OutputRef;
}

/** En un replay por `factId`, `order` es la orden vigente. */
export interface MaterialFactResult extends OrderChangeResult {
  readonly fact: MaterialFactDto;
}
