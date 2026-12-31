import type { CompanyScope, Line, WorkOrder } from "../../domain/index.js";
import { changeOrder } from "./command-support.js";
import type { LineInput, OrderChangeResult } from "./dto.js";
import type { WorkOrderUnitOfWork } from "./ports.js";

/** Aplica una operacion nombrada a una linea; queda interna para no exponer el reemplazo libre. */
export function lineCommand(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  operation: string,
  input: LineInput,
  payload: Readonly<Record<string, unknown>>,
  change: (line: Line, at: Date, order: WorkOrder) => Line,
): Promise<OrderChangeResult> {
  const { lineId } = input;
  return changeOrder(
    unitOfWork,
    scope,
    operation,
    input,
    { lineId, ...payload },
    (order, _actorId, at) => ({
      order: order.updateLine(lineId, (line) => change(line, at, order)),
    }),
  );
}
