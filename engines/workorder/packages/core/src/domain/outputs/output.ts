import type { ItemIdentifier } from "../items/dto.js";
import { ItemId } from "../items/value-objects/item-id.js";
import { TextRules } from "../shared/rules/text.js";
import type { CreateOutputDto, DestinationRecord } from "./dto.js";
import { OutputError } from "./errors.js";
import { DestinationRules } from "./rules.js";
import type { Destination } from "./rules.js";
import { OutputId } from "./value-objects/output-id.js";

interface OutputState {
  readonly id: OutputId;
  readonly kind: string;
  readonly label: string;
  readonly description: string;
  readonly identifiers: readonly ItemIdentifier[];
  readonly attributes: Readonly<Record<string, string>>;
  readonly itemIds: readonly ItemId[];
  readonly replacesItem: boolean;
  readonly plannedDestination: Destination;
  readonly destination: DestinationRecord | undefined;
  readonly stocked: boolean;
}

/** Salida de la orden: lo que el trabajo devuelve, con las entradas de las que proviene (R3). */
export class Output {
  readonly id: OutputId;
  readonly kind: string;
  readonly label: string;
  readonly description: string;
  readonly identifiers: readonly ItemIdentifier[];
  readonly attributes: Readonly<Record<string, string>>;
  readonly itemIds: readonly ItemId[];
  /** Es el equipo de sus entradas: entregarla las saca del taller (S35). */
  readonly replacesItem: boolean;
  readonly plannedDestination: Destination;
  readonly destination: DestinationRecord | undefined;
  /** Ya se publico su paso a stock: no se publica de nuevo ni cambia de destino. */
  readonly stocked: boolean;

  private constructor(state: OutputState) {
    this.id = state.id;
    this.kind = state.kind;
    this.label = state.label;
    this.description = state.description;
    this.identifiers = state.identifiers;
    this.attributes = state.attributes;
    this.itemIds = state.itemIds;
    this.replacesItem = state.replacesItem;
    this.plannedDestination = state.plannedDestination;
    this.destination = state.destination;
    this.stocked = state.stocked;
    Object.freeze(this);
  }

  static create(dto: CreateOutputDto): Output {
    const invalid = () => OutputError.invalid();
    if (typeof dto !== "object" || dto === null) throw invalid();
    const itemIds = dto.itemIds ?? [];
    const identifiers = dto.identifiers ?? [];
    if (!Array.isArray(itemIds) || !Array.isArray(identifiers)) throw invalid();
    const replacesItem = itemIds.length === 0 ? (dto.replacesItem ?? false) : dto.replacesItem;
    if (typeof replacesItem !== "boolean" || (replacesItem && itemIds.length === 0)) {
      throw invalid();
    }
    // Array.from convierte los huecos en undefined, que map saltearia.
    return new Output({
      id: new OutputId(dto.id),
      kind: TextRules.requireText(dto.kind, invalid),
      label: TextRules.requireText(dto.label, invalid),
      description: TextRules.requireText(dto.description, invalid),
      identifiers: Object.freeze(
        Array.from(identifiers as readonly ItemIdentifier[]).map((identifier) =>
          Object.freeze({
            type: TextRules.requireText(identifier?.type, invalid),
            value: TextRules.requireText(identifier.value, invalid),
          }),
        ),
      ),
      attributes: TextRules.requireAttributes(dto.attributes ?? {}, invalid),
      itemIds: Object.freeze(
        [...new Set(Array.from(itemIds as readonly string[]))].map(
          (id) => new ItemId(TextRules.requireText(id, invalid)),
        ),
      ),
      replacesItem,
      plannedDestination: DestinationRules.require(dto.plannedDestination),
      destination: undefined,
      stocked: false,
    });
  }

  withPlannedDestination(plannedDestination: Destination): Output {
    return new Output({ ...this, plannedDestination });
  }

  withDestination(destination: DestinationRecord): Output {
    return new Output({ ...this, destination: Object.freeze({ ...destination }) });
  }

  markStocked(): Output {
    return new Output({ ...this, stocked: true });
  }
}
