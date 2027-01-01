import type { Authorization, OrderId } from "../../domain/index.js";

/** Solo agrega: una decision guardada no se reemplaza ni se borra (S22, S23). */
export interface AuthorizationRepository {
  /** false si el id ya existe. */
  insert(authorization: Authorization): Promise<boolean>;
  /** En orden de registro. */
  listByOrder(orderId: OrderId): Promise<readonly Authorization[]>;
}
