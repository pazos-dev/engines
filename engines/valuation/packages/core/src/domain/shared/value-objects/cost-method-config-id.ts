import { CostMethodConfigIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de una configuracion de metodo de costo; no se interpreta ni normaliza. */
export class CostMethodConfigId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CostMethodConfigId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CostMethodConfigIdError.invalid();
    }
    return new CostMethodConfigId(value);
  }

  equals(other: CostMethodConfigId): boolean {
    return other instanceof CostMethodConfigId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
