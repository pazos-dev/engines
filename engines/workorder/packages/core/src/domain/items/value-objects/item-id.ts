import { TextRules } from "../../shared/rules/text.js";
import { ItemError } from "../errors.js";

/** Identificador opaco y estable: nunca se normaliza ni se supone un formato. */
export class ItemId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => ItemError.invalidId());
    Object.freeze(this);
  }

  equals(other: ItemId): boolean {
    return other instanceof ItemId && other.value === this.value;
  }
}
