import type { Execution, ExecutionId, OrderId } from "../../domain/index.js";

/** Solo agrega: una ejecucion guardada no se reemplaza ni se borra. */
export interface ExecutionRepository {
  /** false si el id ya existe en la empresa. */
  insert(execution: Execution): Promise<boolean>;
  findById(id: ExecutionId): Promise<Execution | null>;
  /** En orden de registro. */
  listByOrder(orderId: OrderId): Promise<readonly Execution[]>;
}
