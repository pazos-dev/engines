import type { Execution } from "../../domain/index.js";
import type { ExecutionDto } from "./dto.js";

export function executionToDto(execution: Execution): ExecutionDto {
  return {
    executionId: execution.id.value,
    orderId: execution.orderId.value,
    lineId: execution.lineId.value,
    quantity: execution.quantity.toDecimal(),
    effectiveAt: execution.effectiveAt.toISOString(),
    actorId: execution.actorId,
    recordedAt: execution.recordedAt.toISOString(),
    lineRevision: execution.lineRevision,
    authorizationId: execution.authorizationId,
  };
}
