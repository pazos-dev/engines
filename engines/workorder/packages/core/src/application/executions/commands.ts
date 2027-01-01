import { Execution, ExecutionId } from "../../domain/index.js";
import type { CompanyScope } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import { executionMessage } from "../orders/events.js";
import { recordLineFact } from "../orders/line-fact-command.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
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
      create: (actorId, at) =>
        Execution.create({
          id: executionId,
          orderId,
          lineId,
          quantity,
          effectiveAt,
          actorId,
          recordedAt: at,
        }),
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
