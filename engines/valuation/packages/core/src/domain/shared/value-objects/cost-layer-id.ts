import { CostLayerIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de una capa de costo FIFO; no se interpreta ni normaliza. */
export class CostLayerId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CostLayerId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CostLayerIdError.invalid();
    }
    return new CostLayerId(value);
  }

  equals(other: CostLayerId): boolean {
    return other instanceof CostLayerId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
