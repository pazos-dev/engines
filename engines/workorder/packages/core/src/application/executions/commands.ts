import { Execution, ExecutionError, ExecutionId } from "../../domain/index.js";
import type { CompanyScope, WorkOrder } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import { executionMessage } from "../orders/events.js";
import { recordLineFact } from "../orders/line-fact-command.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import type { ExecutionResult, RecordExecutionInput } from "./dto.js";
import { executionToDto } from "./mappers.js";

export class ExecutionCommands {
  private constructor() {}

  /** Exige la linea en curso, o sea autorizada en su revision vigente (R2, R4). */
  static async recordExecution(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RecordExecutionInput,
  ): Promise<ExecutionResult> {
    input = capture.recordExecution(input);
    const { orderId, lineId, executionId, quantity, effectiveAt } = input;
    const { status, order, fact } = await recordLineFact(unitOfWork, scope, {
      operation: "record-execution",
      input,
      payload: { lineId, executionId, quantity, effectiveAt },
      create: async (actorId, at, context) => {
        // Un replay conserva la cobertura guardada: la linea puede haber cambiado desde entonces.
        const covered =
          context.existing ?? (await coverage(context.tx, context.current, lineId, quantity));
        return Execution.create({
          id: executionId,
          orderId,
          lineId,
          quantity,
          effectiveAt,
          actorId,
          recordedAt: at,
          lineRevision: covered.lineRevision,
          authorizationId: covered.authorizationId,
        });
      },
      find: (tx) => tx.executions.findById(new ExecutionId(executionId)),
      conflict: () => WorkOrderApplicationError.executionConflict(),
      insert: (tx, execution) => tx.executions.insert(execution),
      apply: (current, execution) =>
        current.updateLine(lineId, (line) => line.execute(execution.quantity)),
      messages: (execution, companyId) => [executionMessage(companyId, execution)],
      toDto: executionToDto,
    });
    return { status, order, execution: fact };
  }
}

/** La revision vigente de la linea y la aprobacion que la cubre (R2, S36). */
async function coverage(
  tx: WorkOrderTransaction,
  order: WorkOrder,
  lineId: string,
  quantity: RecordExecutionInput["quantity"],
): Promise<{ readonly lineRevision: number; readonly authorizationId: string }> {
  const { revision } = order.line(lineId);
  const authorization = (await tx.authorizations.listByOrder(order.id)).find(
    (entry) =>
      entry.decision === "approved" &&
      entry.lines.some((line) => line.lineId.value === lineId && line.revision === revision),
  );
  if (authorization === undefined) {
    // Sin aprobacion la linea no esta en curso: su propia regla da el error que corresponde.
    order.updateLine(lineId, (line) => line.execute(quantity));
    throw ExecutionError.uncovered();
  }
  return { lineRevision: revision, authorizationId: authorization.id.value };
}
