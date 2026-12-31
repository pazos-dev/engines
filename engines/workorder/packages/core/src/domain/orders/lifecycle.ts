/** Construye los hechos de destino, cierre, reapertura y entrega con sus reglas (R1, R3). */
import type { Line } from "../lines/line.js";
import type { DestinationRecord } from "../outputs/dto.js";
import { DestinationRules } from "../outputs/rules.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { CloseOrderDto, HandoverDto, RecordDestinationDto, ReopenDto } from "./dto.js";
import { OrderError } from "./errors.js";
import type { OrderType, TechnicalStatus } from "./rules.js";
import { findThing, isUnfinished, requireAllowedDestination } from "./things.js";
import { requireHandoverThings } from "./things.js";
import type { Things } from "./things.js";
import type { Closure, Handover } from "./value-objects/closure.js";

const time = (at: Date) =>
  InstantRules.requireInstant(at, () => OrderError.invalidInstant()).getTime();
const actor = (value: string) => TextRules.requireText(value, () => OrderError.invalidActor());
const reasonText = (value: unknown, message: string) =>
  TextRules.requireText(value, () => OrderError.reasonRequired(message));

export function destinationRecord(
  type: OrderType,
  lines: readonly Line[],
  things: Things,
  dto: RecordDestinationDto,
): DestinationRecord {
  const { target, reason } = dto;
  const kind = requireAllowedDestination(type, DestinationRules.require(dto.destination));
  const planned = findThing(things, target).plannedDestination;
  const needsReason =
    kind === "returned_unrepaired" ||
    (planned !== undefined && planned !== kind) ||
    isUnfinished(lines, target, things);
  return Object.freeze({
    kind,
    ...(reason === undefined && !needsReason
      ? {}
      : { reason: reasonText(reason, "this destination needs a reason") }),
    at: time(dto.at),
    actorId: actor(dto.actorId),
  });
}

/** Los cronometros y turnos abiertos todavia no existen (T9.11, T9.12). */
export function closureOf(dto: CloseOrderDto, lineCount: number, status: TechnicalStatus): Closure {
  if (lineCount === 0) {
    reasonText(dto.reason, "closing an order without lines needs a reason");
  } else if (status !== "done" && status !== "cancelled") {
    throw OrderError.notFinished();
  }
  return Object.freeze({
    at: time(dto.at),
    actorId: actor(dto.actorId),
    ...(dto.reason === undefined
      ? {}
      : { reason: reasonText(dto.reason, "a closing reason cannot be blank") }),
  });
}

export function reopenedClosure(last: Closure, dto: ReopenDto): Closure {
  const reopened = Object.freeze({
    at: time(dto.at),
    actorId: actor(dto.actorId),
    reason: reasonText(dto.reason, "reopening needs a reason"),
  });
  return Object.freeze({ ...last, reopened });
}

export function handoverOf(
  dto: HandoverDto,
  things: Things,
  delivered: readonly Handover[],
  closure: number,
): Handover {
  const invalid = () => OrderError.invalidHandover();
  return Object.freeze({
    id: TextRules.requireText(dto.id, invalid),
    things: requireHandoverThings(dto.things, things, delivered, closure),
    receivedBy: TextRules.requireText(dto.receivedBy, invalid),
    handedOverBy: actor(dto.actorId),
    at: time(dto.at),
    closure,
  });
}
