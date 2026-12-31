import type { Intake, Line, WorkOrder } from "../../domain/index.js";
import type { IntakeDto, LineDto, OrderDto, OrderViewDto } from "./dto.js";

export function intakeToDto(intake: Intake): IntakeDto {
  return {
    id: intake.id.value,
    customer: { ...intake.customer },
    receivedAt: intake.receivedAt.toISOString(),
    receivedBy: intake.receivedBy,
  };
}

function lineToDto(line: Line): LineDto {
  const { service, reason, heldSince } = line;
  return {
    id: line.id.value,
    description: line.description,
    quantity: line.quantity.toDecimal(),
    executedQuantity: line.executedQuantity.toDecimal(),
    materials: line.materials.map((material) => ({
      ...material,
      quantity: material.quantity.toDecimal(),
    })),
    ...(service === undefined ? {} : { service }),
    itemIds: line.itemIds.map((id) => id.value),
    steps: line.steps,
    assignees: line.assignees,
    status: line.status,
    revision: line.revision,
    ...(reason === undefined ? {} : { reason }),
    ...(heldSince === undefined ? {} : { heldSince: heldSince.toISOString() }),
  };
}

export function orderToDto(order: WorkOrder): OrderDto {
  const { customer, intakeId, description, place } = order;
  return {
    id: order.id.value,
    number: order.number.value,
    displayNumber: order.number.toString(),
    type: order.type,
    ...(customer === undefined ? {} : { customer: { ...customer } }),
    ...(intakeId === undefined ? {} : { intakeId: intakeId.value }),
    ...(description === undefined ? {} : { description }),
    ...(place === undefined ? {} : { place }),
    items: order.items.map((item) => ({ ...item, id: item.id.value })),
    lines: order.lines.map(lineToDto),
    openedAt: order.openedAt.toISOString(),
    openedBy: order.openedBy,
    promisedAt: order.promisedAt.toISOString(),
    deadlineChanges: order.deadlineChanges.map((change) => ({
      previousPromisedAt: change.previousPromisedAt.toISOString(),
      promisedAt: change.promisedAt.toISOString(),
      at: change.at.toISOString(),
      reason: change.reason,
      actorId: change.actorId,
      waitedMs: change.waitedMs,
    })),
    revision: order.revision,
    technicalStatus: order.technicalStatus,
  };
}

export function orderToView(order: WorkOrder, now: Date): OrderViewDto {
  const remainingMs = order.remainingMs(now);
  return { ...orderToDto(order), remainingMs, overdue: remainingMs < 0 };
}
