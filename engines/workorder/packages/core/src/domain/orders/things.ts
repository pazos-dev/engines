/** Reglas de cosas de la orden: destinos, cierre y entrega (R1, R3). Puras, sin estado. */
import { Item } from "../items/item.js";
import type { Line } from "../lines/line.js";
import { Output } from "../outputs/output.js";
import { DestinationRules } from "../outputs/rules.js";
import type { Destination } from "../outputs/rules.js";
import { TextRules } from "../shared/rules/text.js";
import { OrderError } from "./errors.js";
import type { OrderType } from "./rules.js";
import type { Handover, ThingRef } from "./value-objects/closure.js";

export interface Things {
  readonly items: readonly Item[];
  readonly outputs: readonly Output[];
}

export function findThing({ items, outputs }: Things, target: ThingRef): Item | Output {
  if (target?.kind === "item") {
    const item = items.find((entry) => entry.id.value === target.id);
    if (item === undefined) throw OrderError.unknownItem();
    return item;
  }
  if (target?.kind !== "output") throw OrderError.invalidTarget();
  const output = outputs.find((entry) => entry.id.value === target.id);
  if (output === undefined) throw OrderError.unknownOutput();
  return output;
}

/** Las listas con la cosa cambiada en su lugar. */
export function replaceThing(
  { items, outputs }: Things,
  current: Item | Output,
  updated: Item | Output,
): Things {
  return {
    items: items.map((item) => (item === current && updated instanceof Item ? updated : item)),
    outputs: outputs.map((output) =>
      output === current && updated instanceof Output ? updated : output,
    ),
  };
}

export function requireAllowedDestination(type: OrderType, kind: Destination): Destination {
  if (type === "internal" && DestinationRules.needsCustomer(kind)) {
    throw OrderError.destinationNotAllowed();
  }
  return kind;
}

/**
 * Lo no completado: alguna linea que trabaja sobre la cosa sigue sin terminar. Una linea sin
 * entradas, o una salida sin origen, abarca a toda la orden.
 */
export function isUnfinished(lines: readonly Line[], target: ThingRef, things: Things): boolean {
  const thing = findThing(things, target);
  const itemIds = thing instanceof Output ? thing.itemIds.map((id) => id.value) : [thing.id.value];
  const working = lines.filter(
    (line) =>
      line.itemIds.length === 0 ||
      itemIds.length === 0 ||
      line.itemIds.some((id) => itemIds.includes(id.value)),
  );
  if (working.length === 0) return false;
  return working.some((line) => line.status !== "done");
}

export function requireDisposedThings({ items, outputs }: Things): void {
  if ([...items, ...outputs].some((thing) => thing.destination === undefined)) {
    throw OrderError.pendingDestination();
  }
  // Un plan cambiado despues del destino real exige registrarlo de nuevo, con su motivo (S20).
  const unexplained = [...items, ...outputs].some(
    ({ plannedDestination: planned, destination: actual }) =>
      planned !== undefined && actual?.kind !== planned && actual?.reason === undefined,
  );
  if (unexplained) {
    throw OrderError.pendingDestination("confirm the destination that differs from the new plan");
  }
  const withoutOutput = items.some(
    (item) =>
      item.destination !== undefined &&
      DestinationRules.needsOutput(item.destination.kind) &&
      !outputs.some((output) => output.itemIds.some((id) => id.equals(item.id))),
  );
  if (withoutOutput) throw OrderError.missingOutput();
}

/** Cosas de una entrega: cada una devuelta al cliente y no entregada en este mismo cierre. */
export function requireHandoverThings(
  things: readonly ThingRef[],
  owned: Things,
  delivered: readonly Handover[],
  closure: number,
): readonly ThingRef[] {
  const invalid = () => OrderError.invalidHandover();
  if (!Array.isArray(things) || things.length === 0) throw invalid();
  const key = (thing: ThingRef) => JSON.stringify([thing.kind, thing.id]);
  const previous = new Set(
    delivered
      .filter((entry) => entry.closure === closure)
      .flatMap((entry) => entry.things.map(key)),
  );
  const seen = new Set<string>();
  // Array.from convierte los huecos en undefined, que map saltearia.
  const parsed = Array.from(things as readonly ThingRef[]).map((entry) => {
    if (entry?.kind !== "item" && entry?.kind !== "output") throw invalid();
    const ref = Object.freeze({ kind: entry.kind, id: TextRules.requireText(entry.id, invalid) });
    const { destination } = findThing(owned, ref);
    if (destination === undefined || !DestinationRules.isReturned(destination.kind)) {
      throw OrderError.notReturnable();
    }
    if (seen.has(key(ref))) throw invalid();
    if (previous.has(key(ref))) throw OrderError.alreadyHandedOver();
    seen.add(key(ref));
    return ref;
  });
  return Object.freeze(parsed);
}
