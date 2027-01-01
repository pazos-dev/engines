import type { ThingRef } from "../../domain/index.js";
import type { OrderChangeInput } from "../orders/dto.js";

export type CloseOrderInput = OrderChangeInput & { readonly reason?: string };

export type RecordHandoverInput = OrderChangeInput & {
  readonly things: readonly ThingRef[];
  /** Quien recibe; quien entrega es el actor del ambito. */
  readonly receivedBy: string;
};

export type ReopenOrderInput = OrderChangeInput & { readonly reason: string };
