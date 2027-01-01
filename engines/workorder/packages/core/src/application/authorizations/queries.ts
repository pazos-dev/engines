import { CompanyScope, OrderId } from "../../domain/index.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type { AuthorizationDto } from "./dto.js";
import { authorizationToDto } from "./mappers.js";

export class AuthorizationQueries {
  private constructor() {}

  /** En orden de registro; null si la orden no existe en la empresa. */
  static async listAuthorizations(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<readonly AuthorizationDto[] | null> {
    const id = new OrderId(orderId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      if ((await tx.orders.findById(id)) === null) return null;
      return (await tx.authorizations.listByOrder(id)).map(authorizationToDto);
    });
  }
}
