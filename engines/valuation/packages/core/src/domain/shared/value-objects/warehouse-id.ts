import { WarehouseIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un deposito; no se interpreta ni normaliza. */
export class WarehouseId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): WarehouseId {
    if (!TextRules.isNonEmptyText(value)) {
      throw WarehouseIdError.invalid();
    }
    return new WarehouseId(value);
  }

  equals(other: WarehouseId): boolean {
    return other instanceof WarehouseId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
