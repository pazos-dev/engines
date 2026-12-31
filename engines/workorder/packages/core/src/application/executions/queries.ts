import { CompanyScope, ExecutionId, OrderId } from "../../domain/index.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type { ExecutionDto } from "./dto.js";
import { executionToDto } from "./mappers.js";

export class ExecutionQueries {
  private constructor() {}

  static async getExecution(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    executionId: string,
  ): Promise<ExecutionDto | null> {
    const id = new ExecutionId(executionId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const execution = await tx.executions.findById(id);
      return execution === null ? null : executionToDto(execution);
    });
  }

  /** En orden de registro; null si la orden no existe en la empresa. */
  static async listExecutions(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<readonly ExecutionDto[] | null> {
    const id = new OrderId(orderId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      if ((await tx.orders.findById(id)) === null) return null;
      return (await tx.executions.listByOrder(id)).map(executionToDto);
    });
  }
}
