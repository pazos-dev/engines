import { OrderId, OutputError } from "../../domain/index.js";
import type { OutputRef, WorkOrder } from "../../domain/index.js";
import { WorkOrderApplicationError } from "./errors.js";
import type { WorkOrderTransaction } from "./ports.js";

/** El encadenado apunta a una salida existente de otra orden de la empresa (S24, R3). */
export async function requireOrigin(
  tx: WorkOrderTransaction,
  origin: OutputRef | undefined,
  receivingOrderId?: string,
): Promise<void> {
  if (origin === undefined) return;
  const { orderId, outputId } = origin ?? {};
  if ([orderId, outputId].some((id) => typeof id !== "string" || id.trim() === "")) {
    throw OutputError.invalidOrigin();
  }
  const source =
    orderId === receivingOrderId ? null : await tx.orders.findById(new OrderId(orderId));
  if (source?.outputs.some((output) => output.id.value === outputId) !== true) {
    throw WorkOrderApplicationError.originNotFound();
  }
}

/**
 * La orden original de un retrabajo, que debe existir en la empresa (S31). Se bloquea antes que la
 * plantilla, en el mismo orden que aplicarle una: al reves las dos transacciones se esperarian.
 */
export async function requireOriginal(
  tx: WorkOrderTransaction,
  orderId: string | undefined,
): Promise<WorkOrder | undefined> {
  if (orderId === undefined) return undefined;
  const original = await tx.orders.findForUpdate(new OrderId(orderId));
  if (original === null) throw WorkOrderApplicationError.originalNotFound();
  return original;
}
