import { Authorization } from "../../domain/index.js";
import type { AuthorizationDecision, CompanyScope } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { changeOrder } from "../orders/command-support.js";
import type { OrderChangeResult } from "../orders/dto.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type { AuthorizeLinesInput, RejectLinesInput } from "./dto.js";

/** Decisiones del cliente sobre el alcance; las ordenes internas no las aceptan. */
export class AuthorizationCommands {
  private constructor() {}

  static authorizeLines(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AuthorizeLinesInput,
  ): Promise<OrderChangeResult> {
    return decide(unitOfWork, scope, "authorize-lines", "approved", capture.authorizeLines(input));
  }

  static rejectLines(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RejectLinesInput,
  ): Promise<OrderChangeResult> {
    return decide(unitOfWork, scope, "reject-lines", "rejected", capture.rejectLines(input));
  }
}

function decide(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  operation: string,
  decision: AuthorizationDecision,
  input: AuthorizeLinesInput & { readonly reason?: string },
): Promise<OrderChangeResult> {
  const { decidedBy, channel, lines, quoteRef, reason } = input;
  const content = {
    decidedBy,
    channel,
    lines,
    ...(quoteRef === undefined ? {} : { quoteRef }),
    ...(reason === undefined ? {} : { reason }),
  };
  return changeOrder(unitOfWork, scope, operation, input, content, (order, actorId, at, newId) => {
    const authorization = Authorization.decide({
      ...content,
      id: newId(),
      orderId: order.id.value,
      decision,
      at,
      actorId,
    });
    return { order: order.applyDecision(authorization), authorization };
  });
}
