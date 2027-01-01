import type { MaterialFact, MaterialFactId, OrderId } from "../../domain/index.js";

/** Solo agrega: una correccion es un hecho compensatorio (R5). */
export interface MaterialFactRepository {
  /** false si el id ya existe en la empresa. */
  insert(fact: MaterialFact): Promise<boolean>;
  findById(id: MaterialFactId): Promise<MaterialFact | null>;
  /** En orden de registro. */
  listByOrder(orderId: OrderId): Promise<readonly MaterialFact[]>;
}
