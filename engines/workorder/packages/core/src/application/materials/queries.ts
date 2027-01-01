import { CompanyScope, OrderId } from "../../domain/index.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type { MaterialFactDto } from "./dto.js";
import { materialFactToDto } from "./mappers.js";

export class MaterialQueries {
  private constructor() {}

  /** En orden de registro; null si la orden no existe en la empresa. */
  static async listMaterialFacts(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<readonly MaterialFactDto[] | null> {
    const id = new OrderId(orderId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      if ((await tx.orders.findById(id)) === null) return null;
      return (await tx.materialFacts.listByOrder(id)).map(materialFactToDto);
    });
  }
}
