import { TextRules } from "../shared/rules/text.js";
import { UnitId } from "../shared/index.js";
import { GrantError } from "./errors.js";

/** Identidad comercial opaca de un hecho de origen; nunca se deduce del documento solo. */
export interface GrantSourceFactProps {
  readonly producer: unknown;
  readonly factKind: unknown;
  readonly factId: unknown;
  readonly sourceDocumentId?: unknown;
  readonly sourceLineId?: unknown;
  readonly unitId?: unknown;
}

export interface GrantSourceFactJSON {
  readonly producer: string;
  readonly factKind: string;
  readonly factId: string;
  readonly sourceDocumentId?: string;
  readonly sourceLineId?: string;
  readonly unitId?: string;
}

/** Hecho de origen persistible para dedupe durable por empresa, productor, hecho, linea y unidad. */
export class GrantSourceFact {
  readonly producer: string;
  readonly factKind: string;
  readonly factId: string;
  readonly sourceDocumentId?: string;
  readonly sourceLineId?: string;
  readonly unitId?: UnitId;

  private constructor(
    producer: string,
    factKind: string,
    factId: string,
    sourceDocumentId: string | undefined,
    sourceLineId: string | undefined,
    unitId: UnitId | undefined,
  ) {
    this.producer = producer;
    this.factKind = factKind;
    this.factId = factId;
    if (sourceDocumentId !== undefined) {
      this.sourceDocumentId = sourceDocumentId;
    }
    if (sourceLineId !== undefined) {
      this.sourceLineId = sourceLineId;
    }
    if (unitId !== undefined) {
      this.unitId = unitId;
    }
    Object.freeze(this);
  }

  static create(props: GrantSourceFactProps): GrantSourceFact {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw GrantError.invalidSourceFact("source fact props must be an object");
    }
    return new GrantSourceFact(
      requireText(props.producer, "producer"),
      requireText(props.factKind, "factKind"),
      requireText(props.factId, "factId"),
      optionalText(props.sourceDocumentId, "sourceDocumentId"),
      optionalText(props.sourceLineId, "sourceLineId"),
      optionalUnitId(props.unitId),
    );
  }

  withUnitId(unitId: UnitId): GrantSourceFact {
    if (!(unitId instanceof UnitId)) {
      throw GrantError.invalidSourceFact("source fact unitId must be a UnitId");
    }
    if (this.unitId !== undefined && !this.unitId.equals(unitId)) {
      throw GrantError.invalidSourceFact(
        "source fact unitId does not match the grant subject unitId",
      );
    }
    return new GrantSourceFact(
      this.producer,
      this.factKind,
      this.factId,
      this.sourceDocumentId,
      this.sourceLineId,
      unitId,
    );
  }

  equals(other: GrantSourceFact): boolean {
    return (
      other instanceof GrantSourceFact &&
      this.hasSameDurableIdentity(other) &&
      this.sourceDocumentId === other.sourceDocumentId
    );
  }

  /**
   * Identidad durable del hecho: productor, clase, id, linea y unidad. El documento de origen
   * forma parte del fingerprint semantico, no de la clave de deduplicacion.
   */
  hasSameDurableIdentity(other: GrantSourceFact): boolean {
    return (
      other instanceof GrantSourceFact &&
      this.producer === other.producer &&
      this.factKind === other.factKind &&
      this.factId === other.factId &&
      this.sourceLineId === other.sourceLineId &&
      sameOptionalUnit(this.unitId, other.unitId)
    );
  }

  toJSON(): GrantSourceFactJSON {
    return {
      producer: this.producer,
      factKind: this.factKind,
      factId: this.factId,
      ...(this.sourceDocumentId !== undefined ? { sourceDocumentId: this.sourceDocumentId } : {}),
      ...(this.sourceLineId !== undefined ? { sourceLineId: this.sourceLineId } : {}),
      ...(this.unitId !== undefined ? { unitId: this.unitId.value } : {}),
    };
  }
}

function requireText(value: unknown, field: string): string {
  if (!TextRules.isNonEmptyText(value)) {
    throw GrantError.invalidSourceFact(`source fact ${field} must be a non-empty string`);
  }
  return value;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!TextRules.isNonEmptyText(value)) {
    throw GrantError.invalidSourceFact(
      `source fact ${field} must be a non-empty string when present`,
    );
  }
  return value;
}

function optionalUnitId(value: unknown): UnitId | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (value instanceof UnitId) {
    return value;
  }
  if (!TextRules.isNonEmptyText(value)) {
    throw GrantError.invalidSourceFact("source fact unitId must be a non-empty string");
  }
  return UnitId.from(value);
}

function sameOptionalUnit(left: UnitId | undefined, right: UnitId | undefined): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.equals(right);
}
