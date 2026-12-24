import { TextRules } from "../../shared/rules/text.js";
import { PolicyError } from "../errors.js";

export interface PolicyCoverageProps {
  readonly description: string;
  readonly inclusions?: readonly string[] | undefined;
  readonly exclusions?: readonly string[] | undefined;
}

export interface PolicyCoverageJSON {
  readonly description: string;
  readonly inclusions: readonly string[];
  readonly exclusions: readonly string[];
}

/**
 * Condiciones configuradas de una politica: descripcion no vacia, inclusiones y exclusiones
 * como listas congeladas de texto no vacio. No decide automaticamente sobre reclamos.
 */
export class PolicyCoverage {
  readonly description: string;
  readonly inclusions: readonly string[];
  readonly exclusions: readonly string[];

  constructor(props: PolicyCoverageProps) {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PolicyError.invalidCoverage("coverage must be an object with a description");
    }

    if (!TextRules.isNonEmptyText(props.description)) {
      throw PolicyError.invalidCoverage("coverage description must be a non-empty string");
    }

    this.description = props.description;
    this.inclusions = freezeTextList(props.inclusions, "inclusions");
    this.exclusions = freezeTextList(props.exclusions, "exclusions");
    Object.freeze(this);
  }

  equals(other: PolicyCoverage): boolean {
    return (
      other instanceof PolicyCoverage &&
      this.description === other.description &&
      sameTextList(this.inclusions, other.inclusions) &&
      sameTextList(this.exclusions, other.exclusions)
    );
  }

  toJSON(): PolicyCoverageJSON {
    return {
      description: this.description,
      inclusions: [...this.inclusions],
      exclusions: [...this.exclusions],
    };
  }
}

function freezeTextList(value: unknown, field: string): readonly string[] {
  if (value === undefined) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw PolicyError.invalidCoverage(`coverage ${field} must be a list of non-empty strings`);
  }
  const copy: string[] = [];
  for (const item of value) {
    if (!TextRules.isNonEmptyText(item)) {
      throw PolicyError.invalidCoverage(`coverage ${field} must contain non-empty strings`);
    }
    copy.push(item);
  }
  return Object.freeze(copy);
}

function sameTextList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}
