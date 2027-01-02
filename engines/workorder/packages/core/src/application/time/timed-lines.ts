import type { OrderId } from "../../domain/index.js";
import type { WorkOrderTransaction } from "../orders/ports.js";

/**
 * Lineas de la orden con tiempo registrado (R2). Se llama con la orden bloqueada: los comandos de
 * tiempo toman el mismo bloqueo, asi que no puede aparecer uno mientras se decide.
 */
export async function timedLineIds(
  tx: WorkOrderTransaction,
  orderId: OrderId,
): Promise<ReadonlySet<string>> {
  const entries = await tx.timeEntries.listByOrder(orderId);
  return new Set(entries.filter((entry) => entry.countsAsWork).map((entry) => entry.lineId.value));
}
