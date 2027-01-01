import type { Decimal } from "@pazos-dev/money";
import type { LineInput, OrderChangeResult } from "../orders/dto.js";

export type RecordExecutionInput = LineInput & {
  readonly executionId: string;
  readonly quantity: Decimal;
  readonly effectiveAt: Date;
};

export interface ExecutionDto {
  readonly executionId: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly quantity: string;
  readonly effectiveAt: string;
  readonly actorId: string;
  readonly recordedAt: string;
  readonly lineRevision: number;
  readonly authorizationId: string;
}

/** En un replay por `executionId`, `order` es la orden vigente. */
export interface ExecutionResult extends OrderChangeResult {
  readonly execution: ExecutionDto;
}
