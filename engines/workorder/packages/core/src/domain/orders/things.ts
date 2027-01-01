/** Reglas de cosas de la orden: destinos, cierre y entrega (R1, R3). Puras, sin estado. */
import { Item } from "../items/item.js";
import type { Line } from "../lines/line.js";
import { Output } from "../outputs/output.js";
import { DestinationRules } from "../outputs/rules.js";
import type { Destination } from "../outputs/rules.js";
import { TextRules } from "../shared/rules/text.js";
import { replacedKeys, thingKey } from "./custody.js";
import { OrderError } from "./errors.js";
import type { OrderType } from "./rules.js";
import { requireOnePlacePerUnit } from "./units.js";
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

/** Cuando el destino real tiene que explicar por que (S20). */
export function needsReason(
  lines: readonly Line[],
  target: ThingRef,
  things: Things,
  kind: Destination,
): boolean {
  return (
    kind === "returned_unrepaired" ||
    findThing(things, target).plannedDestination !== kind ||
    isUnfinished(lines, target, things)
  );
}

export function requireDisposedThings(lines: readonly Line[], things: Things): void {
  const { items, outputs } = things;
  if ([...items, ...outputs].some((thing) => thing.destination === undefined)) {
    throw OrderError.pendingDestination();
  }
  // Un plan cambiado despues del destino real exige registrarlo de nuevo, con su motivo (S20).
  const unexplained = [...items, ...outputs].some(
    ({ plannedDestination: planned, destination: actual }) =>
      actual?.kind !== planned && actual?.reason === undefined,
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
  requireOnePlacePerUnit(things);
  // Pudo quedar trabajo sin terminar despues de registrar el destino. Lo que ya salio a stock no se
  // puede registrar de nuevo, asi que no se vuelve a exigir.
  const unfinished = [...items, ...outputs].some((thing) => {
    if (thing.destination === undefined || thing.destination.reason !== undefined) return false;
    if (thing.stocked) return false;
    const kind = thing instanceof Output ? "output" : "item";
    const target = { kind, id: thing.id.value } as const;
    return needsReason(lines, target, things, thing.destination.kind);
  });
  if (unfinished) {
    throw OrderError.pendingDestination("record again, with a reason, what has unfinished work");
  }
}

export function departedItemIds(
  { items, outputs }: Things,
  handovers: readonly Handover[],
  closure: number,
): readonly string[] {
  const things = handovers
    .filter((entry) => entry.closure === closure)
    .flatMap((entry) => entry.things);
  const handed = (kind: ThingRef["kind"]) =>
    new Set(things.filter((thing) => thing.kind === kind).map((thing) => thing.id));
  const handedOutputs = handed("output");
  const delivered = new Set([
    ...handed("item"),
    ...outputs
      .filter((output) => output.replacesItem && handedOutputs.has(output.id.value))
      .flatMap((output) => output.itemIds.map((id) => id.value)),
  ]);
  return items
    .filter(({ id, destination }) => {
      if (destination === undefined) return false;
      return !DestinationRules.isReturned(destination.kind) || delivered.has(id.value);
    })
    .map((item) => item.id.value);
}

/** Cosas de una entrega: devueltas al cliente y que no esten ya afuera (S35). */
export function requireHandoverThings(
  things: readonly ThingRef[],
  owned: Things,
  delivered: readonly Handover[],
  closure: number,
  out: ReadonlySet<string>,
): readonly ThingRef[] {
  const invalid = () => OrderError.invalidHandover();
  if (!Array.isArray(things) || things.length === 0) throw invalid();
  const previous = new Set(
    delivered
      .filter((entry) => entry.closure === closure)
      .flatMap((entry) => entry.things.map(thingKey)),
  );
  // Unidades fisicas ya nombradas: la cosa y las entradas que reemplaza.
  const taken = new Set<string>();
  // Array.from convierte los huecos en undefined, que map saltearia.
  const parsed = Array.from(things as readonly ThingRef[]).map((entry) => {
    if (entry?.kind !== "item" && entry?.kind !== "output") throw invalid();
    const ref = Object.freeze({ kind: entry.kind, id: TextRules.requireText(entry.id, invalid) });
    const thing = findThing(owned, ref);
    const { destination } = thing;
    if (destination === undefined || !DestinationRules.isReturned(destination.kind)) {
      throw OrderError.notReturnable();
    }
    const replaced = thing instanceof Output ? replacedKeys(thing) : [];
    const units = [thingKey(ref), ...replaced];
    if (units.some((key) => taken.has(key))) throw invalid();
    if (out.has(thingKey(ref))) {
      throw previous.has(thingKey(ref)) ? OrderError.alreadyHandedOver() : OrderError.thingOut();
    }
    // Un reemplazo de algo que esta afuera es entregar el mismo equipo otra vez.
    if (replaced.some((key) => out.has(key))) throw OrderError.thingOut();
    for (const key of units) taken.add(key);
    return ref;
  });
  return Object.freeze(parsed);
}
