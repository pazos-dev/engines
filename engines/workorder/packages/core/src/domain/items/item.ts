import { TextRules } from "../shared/rules/text.js";
import type { CreateItemDto, ItemIdentifier } from "./dto.js";
import { ItemError } from "./errors.js";
import { ItemId } from "./value-objects/item-id.js";

/** Entrada de la orden. No tiene campos propios de un rubro: van en identificadores y atributos. */
export class Item {
  readonly id: ItemId;
  readonly kind: string;
  readonly label: string;
  readonly identifiers: readonly ItemIdentifier[];
  readonly attributes: Readonly<Record<string, string>>;

  private constructor(dto: CreateItemDto) {
    const invalidIdentifier = () => ItemError.invalidIdentifier();
    this.id = new ItemId(dto.id);
    this.kind = TextRules.requireText(dto.kind, () => ItemError.invalidKind());
    this.label = TextRules.requireText(dto.label, () => ItemError.invalidLabel());
    this.identifiers = Object.freeze(
      (dto.identifiers ?? []).map((identifier) =>
        Object.freeze({
          type: TextRules.requireText(identifier.type, invalidIdentifier),
          value: TextRules.requireText(identifier.value, invalidIdentifier),
        }),
      ),
    );
    this.attributes = TextRules.requireAttributes(dto.attributes ?? {}, () =>
      ItemError.invalidAttribute(),
    );
    Object.freeze(this);
  }

  static create(dto: CreateItemDto): Item {
    return new Item(dto);
  }
}
