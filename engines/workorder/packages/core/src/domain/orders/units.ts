/**
 * Unidad fisica: las entradas unidas por las salidas que las reemplazan, y esas salidas. Esta en un
 * solo lugar y va a stock una sola vez (S35). Una parte es otra unidad. Puras, sin estado.
 */
import type { Item } from "../items/item.js";
import { Output } from "../outputs/output.js";
import { DestinationRules } from "../outputs/rules.js";
import type { Destination } from "../outputs/rules.js";
import { OrderError } from "./errors.js";

interface Units {
  readonly items: readonly Item[];
  readonly outputs: readonly Output[];
}

function unitsOf({ items, outputs }: Units): readonly (readonly (Item | Output)[])[] {
  const replacing = outputs.filter((output) => output.replacesItem);
  let groups = items.map((item) => new Set([item.id.value]));
  for (const { itemIds } of replacing) {
    const joined = groups.filter((group) => itemIds.some(({ value }) => group.has(value)));
    groups = [
      ...groups.filter((group) => !joined.includes(group)),
      new Set(joined.flatMap((group) => [...group])),
    ];
  }
  return groups.map((group) => [
    ...items.filter((item) => group.has(item.id.value)),
    ...replacing.filter((output) => output.itemIds.some(({ value }) => group.has(value))),
  ]);
}

/**
 * Devolver es el cliente. Retener y enviar a stock dejan la unidad en el taller. Convertirla en
 * repuestos o descartarla son, cada uno, un lugar propio.
 */
function placeOf(kind: Destination): string {
  if (DestinationRules.isReturned(kind)) return "customer";
  return DestinationRules.isRetained(kind) || kind === "to_stock" ? "shop" : kind;
}

/** Al cerrar, con todos los destinos registrados y antes de publicar nada. */
export function requireOnePlacePerUnit(things: Units): void {
  for (const unit of unitsOf(things)) {
    const places = new Set(unit.map(({ destination }) => destination && placeOf(destination.kind)));
    if (places.size > 1) {
      throw OrderError.pendingDestination("one unit needs its destinations in the same place");
    }
    const published = unit.filter(
      (thing) => thing instanceof Output && thing.destination?.kind === "to_stock",
    );
    if (published.length > 1) {
      throw OrderError.outputAlreadyStocked("only one output of a unit goes to stock");
    }
  }
}

/** Lo que ya fue a stock, por cualquiera de sus representaciones, no cambia ni se reemplaza. */
export function requireNotStocked(things: Units, thing: Item | Output): void {
  const unit = unitsOf(things).find((entries) => entries.includes(thing)) ?? [thing];
  if (unit.some((entry) => entry.stocked)) {
    throw OrderError.outputAlreadyStocked("the unit already went to stock");
  }
}
