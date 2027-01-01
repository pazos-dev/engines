import type {
  DestinationRecord,
  Intake,
  Item,
  Line,
  Output,
  WorkOrder,
} from "../../domain/index.js";
import type {
  ClosureDto,
  DestinationDto,
  IntakeDto,
  ItemDto,
  LineDto,
  OrderDto,
  OrderViewDto,
  OutputDto,
} from "./dto.js";

const iso = (time: number) => new Date(time).toISOString();

function destinationToDto(record: DestinationRecord): DestinationDto {
  return { ...record, at: iso(record.at) };
}

function itemToDto(item: Item): ItemDto {
  const { kind, label, identifiers, attributes, origin, plannedDestination, destination } = item;
  return {
    id: item.id.value,
    kind,
    label,
    identifiers,
    attributes,
    ...(origin === undefined ? {} : { origin }),
    plannedDestination,
    ...(destination === undefined ? {} : { destination: destinationToDto(destination) }),
  };
}

export function outputToDto(output: Output): OutputDto {
  const { kind, label, description, identifiers, attributes } = output;
  const { plannedDestination, destination } = output;
  return {
    id: output.id.value,
    kind,
    label,
    description,
    identifiers,
    attributes,
    itemIds: output.itemIds.map((id) => id.value),
    replacesItem: output.replacesItem,
    plannedDestination,
    ...(destination === undefined ? {} : { destination: destinationToDto(destination) }),
  };
}

export function intakeToDto(intake: Intake): IntakeDto {
  return {
    id: intake.id.value,
    customer: { ...intake.customer },
    receivedAt: intake.receivedAt.toISOString(),
    receivedBy: intake.receivedBy,
  };
}

function lineToDto(line: Line): LineDto {
  const { service, reason, heldSince, template, estimatedMinutes } = line;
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
    ...(template === undefined ? {} : { template }),
    ...(estimatedMinutes === undefined ? {} : { estimatedMinutes }),
  };
}

export function orderToDto(order: WorkOrder): OrderDto {
  const { customer, intakeId, originalOrderId, description, place } = order;
  return {
    id: order.id.value,
    number: order.number.value,
    displayNumber: order.number.toString(),
    type: order.type,
    ...(customer === undefined ? {} : { customer: { ...customer } }),
    ...(intakeId === undefined ? {} : { intakeId: intakeId.value }),
    ...(originalOrderId === undefined ? {} : { originalOrderId: originalOrderId.value }),
    ...(description === undefined ? {} : { description }),
    ...(place === undefined ? {} : { place }),
    items: order.items.map(itemToDto),
    lines: order.lines.map(lineToDto),
    outputs: order.outputs.map(outputToDto),
    closed: order.closed,
    closures: order.closures.map(({ at, reopened, ...closure }): ClosureDto => ({
      ...closure,
      at: iso(at),
      ...(reopened === undefined ? {} : { reopened: { ...reopened, at: iso(reopened.at) } }),
    })),
    handovers: order.handovers.map((handover) => ({ ...handover, at: iso(handover.at) })),
    reentries: order.reentries.map((reentry) => ({ ...reentry, at: iso(reentry.at) })),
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
  return {
    ...orderToDto(order),
    ...(remainingMs === undefined ? {} : { remainingMs }),
    overdue: remainingMs !== undefined && remainingMs < 0,
  };
}
