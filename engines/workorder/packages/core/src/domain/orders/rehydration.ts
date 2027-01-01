/**
 * Reconstruccion validada de una orden guardada: cada parte pasa por su objeto de valor o entidad,
 * y lo que ninguna fabrica cubre se comprueba aca.
 */
import { Decimal } from "@pazos-dev/money";
import { IntakeId } from "../intakes/value-objects/intake-id.js";
import { Item } from "../items/item.js";
import { Line } from "../lines/line.js";
import { Output } from "../outputs/output.js";
import { DestinationRules } from "../outputs/rules.js";
import type { DestinationRecord } from "../outputs/dto.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { Customer } from "../shared/value-objects/customer.js";
import { OrderError } from "./errors.js";
import type { OrderState } from "./state.js";
import type { StoredLineDto, StoredOrderDto } from "./rehydration-dto.js";
import { ORDER_TYPES } from "./rules.js";
import { findThing, requireAllowedDestination } from "./things.js";
import type { Closure, Handover, Reentry } from "./value-objects/closure.js";
import { DeadlineChange } from "./value-objects/deadline-change.js";
import { OrderId } from "./value-objects/order-id.js";
import { OrderNumber } from "./value-objects/order-number.js";

const invalid = (detail: string) => OrderError.invalidStoredState(detail);
const text = (value: unknown) => TextRules.requireText(value, () => invalid("blank text"));
const instant = (value: unknown) =>
  InstantRules.requireInstant(value, () => OrderError.invalidInstant());
const time = (value: number) => instant(new Date(value)).getTime();

export function restoredOrderState(stored: StoredOrderDto): OrderState {
  const { type, revision } = stored;
  if (!ORDER_TYPES.includes(type)) throw OrderError.invalidType();
  if ((type === "customer") !== (stored.customer !== undefined)) throw OrderError.invalidCustomer();
  if (!Number.isSafeInteger(revision) || revision < 1) throw invalid("order revision");

  const record = (value: DestinationRecord): DestinationRecord => {
    const kind = requireAllowedDestination(type, DestinationRules.require(value.kind));
    return Object.freeze({
      kind,
      ...(value.reason === undefined ? {} : { reason: text(value.reason) }),
      at: time(value.at),
      actorId: text(value.actorId),
    });
  };
  const items = stored.items.map((entry) => {
    const item = Item.create(entry);
    requireAllowedDestination(type, item.plannedDestination);
    const disposed =
      entry.destination === undefined ? item : item.withDestination(record(entry.destination));
    if (!entry.stocked) return disposed;
    if (disposed.destination?.kind !== "to_stock") throw invalid("a stocked item not in stock");
    return disposed.markStocked();
  });
  const outputs = stored.outputs.map((entry) => {
    const born = Output.create(entry);
    requireAllowedDestination(type, born.plannedDestination);
    const output =
      entry.destination === undefined ? born : born.withDestination(record(entry.destination));
    return entry.stocked ? output.markStocked() : output;
  });
  const closures = restoredClosures(stored.closures);
  const openedAt = instant(stored.openedAt);
  const promisedAt = instant(stored.promisedAt);

  return {
    id: new OrderId(stored.id),
    number: new OrderNumber(stored.number),
    type,
    customer: stored.customer === undefined ? undefined : new Customer(stored.customer),
    intakeId: stored.intakeId === undefined ? undefined : new IntakeId(stored.intakeId),
    originalOrderId:
      stored.originalOrderId === undefined ? undefined : new OrderId(stored.originalOrderId),
    description: stored.description === undefined ? undefined : text(stored.description),
    place: stored.place === undefined ? undefined : text(stored.place),
    items,
    lines: stored.lines.map(restoredLine),
    outputs,
    closures,
    handovers: restoredHandovers(stored.handovers, { items, outputs }, closures.length),
    reentries: restoredReentries(stored, { items, outputs }),
    openedAt,
    openedBy: text(stored.openedBy),
    promisedAt,
    deadlineChanges: restoredDeadlines(stored, openedAt, promisedAt),
    revision,
  };
}

function restoredLine(stored: StoredLineDto): Line {
  return Line.rehydrate(stored, {
    id: stored.id,
    description: stored.description,
    quantity: Decimal.fromDecimal(stored.quantity),
    ...(stored.service === undefined ? {} : { service: stored.service }),
    itemIds: stored.itemIds,
    steps: stored.steps,
    assignees: stored.assignees,
    materials: stored.materials.map((material) => ({
      ...material,
      quantity: Decimal.fromDecimal(material.quantity),
    })),
  });
}

/** Solo el ultimo cierre puede seguir sin reapertura (R1). */
function restoredClosures(closures: readonly Closure[]): readonly Closure[] {
  return closures.map((closure, index) => {
    const { reason, reopened } = closure;
    if (reopened === undefined && index < closures.length - 1) {
      throw invalid("a closure before the last one without reopening");
    }
    return Object.freeze({
      at: time(closure.at),
      actorId: text(closure.actorId),
      ...(reason === undefined ? {} : { reason: text(reason) }),
      ...(reopened === undefined
        ? {}
        : {
            reopened: Object.freeze({
              at: time(reopened.at),
              actorId: text(reopened.actorId),
              reason: text(reopened.reason),
            }),
          }),
    });
  });
}

function restoredHandovers(
  handovers: readonly Handover[],
  things: Parameters<typeof findThing>[0],
  closures: number,
): readonly Handover[] {
  return handovers.map((handover) => {
    const { closure } = handover;
    if (!Number.isSafeInteger(closure) || closure < 1 || closure > closures) {
      throw invalid("a handover of an unknown closure");
    }
    if (handover.things.length === 0) throw invalid("an empty handover");
    return Object.freeze({
      id: text(handover.id),
      things: Object.freeze(
        handover.things.map((thing) => {
          findThing(things, thing);
          return Object.freeze({ kind: thing.kind, id: thing.id });
        }),
      ),
      receivedBy: text(handover.receivedBy),
      handedOverBy: text(handover.handedOverBy),
      at: time(handover.at),
      closure,
    });
  });
}

function restoredReentries(
  { reentries = [], handovers }: StoredOrderDto,
  things: Parameters<typeof findThing>[0],
): readonly Reentry[] {
  return reentries.map((reentry) => {
    const { afterHandovers } = reentry;
    const known = afterHandovers >= 1 && afterHandovers <= handovers.length;
    if (!Number.isSafeInteger(afterHandovers) || !known) {
      throw invalid("a re-entry before any handover");
    }
    if (reentry.things.length === 0) throw invalid("an empty re-entry");
    return Object.freeze({
      id: text(reentry.id),
      things: Object.freeze(
        reentry.things.map((thing) => {
          findThing(things, thing);
          return Object.freeze({ kind: thing.kind, id: thing.id });
        }),
      ),
      broughtBy: text(reentry.broughtBy),
      receivedBy: text(reentry.receivedBy),
      at: time(reentry.at),
      afterHandovers,
    });
  });
}

/** Las reprogramaciones forman una cadena que termina en el plazo vigente (S33). */
function restoredDeadlines(
  { deadlineChanges }: StoredOrderDto,
  openedAt: Date,
  promisedAt: Date,
): readonly DeadlineChange[] {
  const changes = deadlineChanges.map(
    (change) =>
      new DeadlineChange(change, change.previousPromisedAt, openedAt, [], change.waitedMs),
  );
  const chain = changes.every((change, index) => {
    const next = changes[index + 1]?.previousPromisedAt ?? promisedAt;
    return change.promisedAt.getTime() === next.getTime();
  });
  if (!chain) throw invalid("the deadline changes do not lead to the promised delivery");
  return changes;
}
