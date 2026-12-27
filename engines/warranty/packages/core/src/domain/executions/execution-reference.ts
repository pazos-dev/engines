import { TextRules } from "../shared/rules/text.js";
import { ExecutionError } from "./errors.js";

export interface ExecutionReferenceProps {
  readonly source: unknown;
  readonly resourceType: unknown;
  readonly resourceId: unknown;
}

export interface ExecutionReferenceJSON {
  readonly source: string;
  readonly resourceType: string;
  readonly resourceId: string;
}

/** Referencia opaca al hecho ejecutado en otro motor (WorkOrder, Billing u host). */
export class ExecutionReference {
  readonly source: string;
  readonly resourceType: string;
  readonly resourceId: string;

  private constructor(source: string, resourceType: string, resourceId: string) {
    this.source = source;
    this.resourceType = resourceType;
    this.resourceId = resourceId;
    Object.freeze(this);
  }

  static create(props: unknown): ExecutionReference {
    if (!isObject(props)) {
      throw ExecutionError.invalidReference();
    }
    return new ExecutionReference(
      requireReferenceText(props.source, "source"),
      requireReferenceText(props.resourceType, "resourceType"),
      requireReferenceText(props.resourceId, "resourceId"),
    );
  }

  static from(value: unknown): ExecutionReference {
    if (value instanceof ExecutionReference) {
      return value;
    }
    return ExecutionReference.create(value);
  }

  static rehydrate(props: ExecutionReferenceProps): ExecutionReference {
    return ExecutionReference.create(props);
  }

  equals(other: ExecutionReference): boolean {
    return (
      other instanceof ExecutionReference &&
      this.source === other.source &&
      this.resourceType === other.resourceType &&
      this.resourceId === other.resourceId
    );
  }

  toJSON(): ExecutionReferenceJSON {
    return {
      source: this.source,
      resourceType: this.resourceType,
      resourceId: this.resourceId,
    };
  }
}

function requireReferenceText(value: unknown, field: string): string {
  if (!TextRules.isNonEmptyText(value)) {
    throw ExecutionError.invalidReference(
      `execution reference ${field} must be a non-empty string`,
    );
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
