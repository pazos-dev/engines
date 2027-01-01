/** Abre una sola orden para todo lo vencido: una orden normal, con su numero e historial (R8). */
import { PreventivePlanError, WorkOrder } from "../../domain/index.js";
import type { PreventiveDue, PreventiveOccurrence, PreventivePlan } from "../../domain/index.js";
import { appendAuthorization, internalAuthorization } from "../orders/command-support.js";
import type { OrderDto } from "../orders/dto.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import { orderToDto } from "../orders/mappers.js";
import type { WorkOrderTransaction } from "../orders/ports.js";
import { copyFromTemplate } from "../templates/copy.js";
import { occurrenceToDto } from "./mappers.js";

export async function openDueOrder(
  tx: WorkOrderTransaction,
  plan: PreventivePlan,
  dues: readonly PreventiveDue[],
  actorId: string,
  at: Date,
): Promise<{ readonly order: OrderDto; readonly occurrences: readonly PreventiveOccurrence[] }> {
  const { type, customer, subject, description, place, template } = plan.content;
  const copy = template === undefined ? undefined : await copyFromTemplate(tx, template);
  const newId = () => tx.idGenerator.newId();
  const order = WorkOrder.create({
    id: newId(),
    number: await tx.numbers.next(),
    type,
    ...(customer === undefined ? {} : { customer }),
    ...(subject === undefined ? {} : { items: [{ ...subject, id: newId() }] }),
    ...(description === undefined ? {} : { description }),
    ...(place === undefined ? {} : { place }),
    ...(copy === undefined ? {} : { copiedLines: copy.lines }),
    openedAt: at,
    openedBy: actorId,
    promisedAt: new Date(at.getTime() + plan.content.promiseAfterMinutes * 60_000),
  });
  if (!(await tx.orders.insert(order))) throw WorkOrderApplicationError.idTaken();
  const recorded = await appendAuthorization(
    tx,
    internalAuthorization(null, order, actorId, at, newId),
  );
  const occurrences: PreventiveOccurrence[] = [];
  // Cada disparador deja su ocurrencia permanente apuntando a la misma orden.
  for (const due of dues) {
    const occurrence: PreventiveOccurrence = {
      ...due,
      planId: plan.id.value,
      planVersion: plan.version,
      orderId: order.id.value,
      at: at.getTime(),
      actorId,
    };
    if (!(await tx.preventivePlans.insertOccurrence(occurrence))) {
      throw PreventivePlanError.occurrenceTaken();
    }
    occurrences.push(occurrence);
  }
  await tx.history.append({
    subject: { kind: "order", id: order.id.value },
    operation: "generate-preventive",
    revision: order.revision,
    actorId,
    at: at.toISOString(),
    details: {
      number: order.number.value,
      preventivePlanId: plan.id.value,
      planVersion: plan.version,
      occurrences: occurrences.map(dueDetails),
      ...copy?.details,
      ...recorded,
    },
  });
  return { order: orderToDto(order), occurrences };
}

/** Lo que vencio, sin lo que ya anota la entrada del historial. */
function dueDetails(occurrence: PreventiveOccurrence) {
  const {
    planId: _planId,
    planVersion: _planVersion,
    orderId: _orderId,
    at: _at,
    actorId: _actorId,
    ...due
  } = occurrenceToDto(occurrence);
  return due;
}
