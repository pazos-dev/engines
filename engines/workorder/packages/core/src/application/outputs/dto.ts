import type { CreateOutputDto, Destination, ThingRef } from "../../domain/index.js";
import type { OrderChangeInput } from "../orders/dto.js";

export type AddOutputInput = OrderChangeInput & { readonly output: CreateOutputDto };

export type ChangePlannedDestinationInput = OrderChangeInput & {
  readonly target: ThingRef;
  readonly destination: Destination;
  readonly reason: string;
};

export type RecordDestinationInput = OrderChangeInput & {
  readonly target: ThingRef;
  readonly destination: Destination;
  readonly reason?: string;
};
