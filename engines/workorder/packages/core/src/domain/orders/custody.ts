/**
 * Que cosas estan afuera (S35): lo entregado y no reingresado. Mover una salida que reemplaza a sus
 * entradas las mueve tambien; una parte se mueve sola. Puras, sin estado.
 */
import type { Item } from "../items/item.js";
import type { Line } from "../lines/line.js";
import { Output } from "../outputs/output.js";
import { DestinationRules } from "../outputs/rules.js";
import type { Destination } from "../outputs/rules.js";
import { TextRules } from "../shared/rules/text.js";
import { OrderError } from "./errors.js";
import { findThing } from "./things.js";
import type { Handover, Reentry, ThingRef } from "./value-objects/closure.js";

interface Custody {
  readonly items: readonly Item[];
  readonly outputs: readonly Output[];
  readonly handovers: readonly Handover[];
  readonly reentries: readonly Reentry[];
}

export const thingKey = ({ kind, id }: ThingRef) => JSON.stringify([kind, id]);

/** Claves de las entradas que la salida es; ninguna si es una parte o algo nuevo. */
export function replacedKeys({ replacesItem, itemIds }: Output): readonly string[] {
  return replacesItem ? itemIds.map(({ value }) => thingKey({ kind: "item", id: value })) : [];
}

function moved(things: readonly ThingRef[], outputs: readonly Output[]): readonly string[] {
  return things.flatMap((thing) => {
    const output =
      thing.kind === "output" ? outputs.find((entry) => entry.id.value === thing.id) : undefined;
    return [thingKey(thing), ...(output === undefined ? [] : replacedKeys(output))];
  });
}

export function outThingKeys({ outputs, handovers, reentries }: Custody): ReadonlySet<string> {
  const out = new Set<string>();
  handovers.forEach((handover, index) => {
    for (const key of moved(handover.things, outputs)) out.add(key);
    for (const reentry of reentries.filter((entry) => entry.afterHandovers === index + 1)) {
      for (const key of moved(reentry.things, outputs)) out.delete(key);
    }
  });
  return out;
}

/**
 * Sin entradas, la linea abarca toda la orden: se detiene solo si nada queda en el taller. Una salida
 * que es un equipo ausente tampoco esta.
 */
export function requireInShop(custody: Custody, { itemIds }: Line): void {
  const out = outThingKeys(custody);
  const isOut = (kind: ThingRef["kind"], id: string) => out.has(thingKey({ kind, id }));
  const blocked =
    itemIds.length > 0
      ? itemIds.some(({ value }) => isOut("item", value))
      : out.size > 0 &&
        custody.items.every(({ id }) => isOut("item", id.value)) &&
        custody.outputs.every(
          (output) =>
            isOut("output", output.id.value) || replacedKeys(output).some((key) => out.has(key)),
        );
  if (blocked) throw OrderError.thingOut();
}

/**
 * Con la cosa afuera, o lo que la representa, solo vale registrar que vuelve al cliente: un destino
 * nuevo dentro del taller exige su reingreso. Repetir el que ya tiene no mueve nada (S35).
 */
export function requireDestinationInShop(
  custody: Custody,
  target: ThingRef,
  kind: Destination,
): void {
  const thing = findThing(custody, target);
  if (DestinationRules.isReturned(kind) || thing.destination?.kind === kind) return;
  const out = outThingKeys(custody);
  const units = [thingKey(target), ...(thing instanceof Output ? replacedKeys(thing) : [])];
  if (units.some((key) => out.has(key))) throw OrderError.thingOut();
}

/** Empezar, reanudar, avanzar o completar; ninguna otra operacion es trabajar sobre la cosa. */
export function startsWork(before: Line, after: Line): boolean {
  const working = after.status === "in_progress" || after.status === "done";
  return (
    (working && after.status !== before.status) ||
    after.executedQuantity.compare(before.executedQuantity) > 0
  );
}

export function reentryOf(
  dto: {
    readonly id: string;
    readonly things: readonly ThingRef[];
    readonly broughtBy: string;
    readonly at: number;
    readonly actorId: string;
  },
  custody: Custody,
): Reentry {
  const invalid = () => OrderError.invalidReentry();
  if (!Array.isArray(dto.things) || dto.things.length === 0) throw invalid();
  const out = outThingKeys(custody);
  const seen = new Set<string>();
  // Array.from convierte los huecos en undefined, que map saltearia.
  const things = Array.from(dto.things as readonly ThingRef[]).map((entry) => {
    if (entry?.kind !== "item" && entry?.kind !== "output") throw invalid();
    const ref = Object.freeze({ kind: entry.kind, id: TextRules.requireText(entry.id, invalid) });
    if (seen.has(thingKey(ref))) throw invalid();
    seen.add(thingKey(ref));
    findThing(custody, ref);
    if (!out.has(thingKey(ref))) throw OrderError.thingNotOut();
    return ref;
  });
  return Object.freeze({
    id: TextRules.requireText(dto.id, invalid),
    things: Object.freeze(things),
    broughtBy: TextRules.requireText(dto.broughtBy, invalid),
    receivedBy: TextRules.requireText(dto.actorId, () => OrderError.invalidActor()),
    at: dto.at,
    afterHandovers: custody.handovers.length,
  });
}
