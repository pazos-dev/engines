import { PhysicalReferenceError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Referencia fisica generica: tipo y valor opacos, sin formato ni unicidad global. */
export interface PhysicalReferenceProps {
  readonly type: string;
  readonly value: string;
}

export interface PhysicalReferenceJSON {
  readonly type: string;
  readonly value: string;
}

/**
 * Identificador fisico opcional de un sujeto de garantia.
 * Conserva una copia defensiva congelada; no interpreta ni normaliza type/value.
 */
export class PhysicalReference {
  readonly type: string;
  readonly value: string;

  constructor(props: PhysicalReferenceProps) {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PhysicalReferenceError.invalidShape();
    }

    const type: unknown = props.type;
    const value: unknown = props.value;
    if (!TextRules.isNonEmptyText(type)) {
      throw PhysicalReferenceError.invalidType();
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw PhysicalReferenceError.invalidValue();
    }

    this.type = type;
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): PhysicalReference {
    if (value instanceof PhysicalReference) {
      return value;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw PhysicalReferenceError.invalidShape();
    }
    const candidate = value as { readonly type?: unknown; readonly value?: unknown };
    if (!TextRules.isNonEmptyText(candidate.type)) {
      throw PhysicalReferenceError.invalidType();
    }
    if (!TextRules.isNonEmptyText(candidate.value)) {
      throw PhysicalReferenceError.invalidValue();
    }
    return new PhysicalReference({ type: candidate.type, value: candidate.value });
  }

  equals(other: PhysicalReference): boolean {
    return (
      other instanceof PhysicalReference && this.type === other.type && this.value === other.value
    );
  }

  toJSON(): PhysicalReferenceJSON {
    return { type: this.type, value: this.value };
  }
}
