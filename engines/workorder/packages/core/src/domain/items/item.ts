import type { DestinationRecord, OutputRef } from "../outputs/dto.js";
import { DestinationRules, requireOutputRef } from "../outputs/rules.js";
import type { Destination } from "../outputs/rules.js";
import { TextRules } from "../shared/rules/text.js";
import type { CreateItemDto, ItemIdentifier } from "./dto.js";
import { ItemError } from "./errors.js";
import { ItemId } from "./value-objects/item-id.js";

interface ItemState {
  readonly id: ItemId;
  readonly kind: string;
  readonly label: string;
  readonly identifiers: readonly ItemIdentifier[];
  readonly attributes: Readonly<Record<string, string>>;
  readonly origin: OutputRef | undefined;
  readonly plannedDestination: Destination;
  readonly destination: DestinationRecord | undefined;
  readonly stocked: boolean;
}

/** Entrada de la orden. No tiene campos propios de un rubro: van en identificadores y atributos. */
export class Item {
  readonly id: ItemId;
  readonly kind: string;
  readonly label: string;
  readonly identifiers: readonly ItemIdentifier[];
  readonly attributes: Readonly<Record<string, string>>;

  readonly origin: OutputRef | undefined;
  readonly plannedDestination: Destination;
  /** Disposicion real de la entrada, aunque no quede nada fisico (R3). */
  readonly destination: DestinationRecord | undefined;
  /** Fue a stock en un cierre: sigue alla aunque la orden se reabra (S35). */
  readonly stocked: boolean;

  private constructor(state: ItemState) {
    this.id = state.id;
    this.kind = state.kind;
    this.label = state.label;
    this.identifiers = state.identifiers;
    this.attributes = state.attributes;
    this.origin = state.origin;
    this.plannedDestination = state.plannedDestination;
    this.destination = state.destination;
    this.stocked = state.stocked;
    Object.freeze(this);
  }

  static create(dto: CreateItemDto): Item {
    const invalidIdentifier = () => ItemError.invalidIdentifier();
    return new Item({
      id: new ItemId(dto?.id),
      kind: TextRules.requireText(dto.kind, () => ItemError.invalidKind()),
      label: TextRules.requireText(dto.label, () => ItemError.invalidLabel()),
      identifiers: Object.freeze(
        // El spread convierte los huecos en undefined, que map saltearia.
        [...(dto.identifiers ?? [])].map((identifier) =>
          Object.freeze({
            type: TextRules.requireText(identifier?.type, invalidIdentifier),
            value: TextRules.requireText(identifier.value, invalidIdentifier),
          }),
        ),
      ),
      attributes: TextRules.requireAttributes(dto.attributes ?? {}, () =>
        ItemError.invalidAttribute(),
      ),
      origin: dto.origin === undefined ? undefined : requireOutputRef(dto.origin),
      plannedDestination: DestinationRules.require(dto.plannedDestination),
      destination: undefined,
      stocked: false,
    });
  }

  withPlannedDestination(plannedDestination: Destination): Item {
    return new Item({ ...this, plannedDestination });
  }

  withDestination(destination: DestinationRecord): Item {
    return new Item({ ...this, destination: Object.freeze({ ...destination }) });
  }

  markStocked(): Item {
    return new Item({ ...this, stocked: true });
  }
}
