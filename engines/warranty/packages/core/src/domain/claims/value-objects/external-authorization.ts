import { TextRules } from "../../shared/rules/text.js";
import { ClaimError } from "../errors.js";

export interface ClaimExternalAuthorizationProps {
  readonly reference: unknown;
  readonly reason: unknown;
  readonly evidenceDocumentId: unknown;
}

export interface ClaimExternalAuthorizationJSON {
  readonly reference: string;
  readonly reason: string;
  readonly evidenceDocumentId: string;
}

/**
 * Autorizacion externa opaca del host para abrir un reclamo fuera de la vigencia.
 * Conserva solo referencia, motivo y documento de evidencia; no ejecuta logica de permisos.
 */
export class ClaimExternalAuthorization {
  readonly reference: string;
  readonly reason: string;
  readonly evidenceDocumentId: string;

  private constructor(reference: string, reason: string, evidenceDocumentId: string) {
    this.reference = reference;
    this.reason = reason;
    this.evidenceDocumentId = evidenceDocumentId;
    Object.freeze(this);
  }

  static create(props: ClaimExternalAuthorizationProps): ClaimExternalAuthorization {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw ClaimError.invalidExternalAuthorization(
        "claim external authorization props must be an object",
      );
    }
    const reference = requireText(props.reference, "reference");
    const reason = requireText(props.reason, "reason");
    const evidenceDocumentId = requireText(props.evidenceDocumentId, "evidenceDocumentId");
    return new ClaimExternalAuthorization(reference, reason, evidenceDocumentId);
  }

  static from(value: unknown): ClaimExternalAuthorization {
    if (value instanceof ClaimExternalAuthorization) {
      return value;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw ClaimError.invalidExternalAuthorization(
        "claim external authorization must be an object",
      );
    }
    const candidate = value as Record<string, unknown>;
    return ClaimExternalAuthorization.create({
      reference: candidate.reference,
      reason: candidate.reason,
      evidenceDocumentId: candidate.evidenceDocumentId,
    });
  }

  equals(other: ClaimExternalAuthorization): boolean {
    return (
      other instanceof ClaimExternalAuthorization &&
      this.reference === other.reference &&
      this.reason === other.reason &&
      this.evidenceDocumentId === other.evidenceDocumentId
    );
  }

  toJSON(): ClaimExternalAuthorizationJSON {
    return {
      reference: this.reference,
      reason: this.reason,
      evidenceDocumentId: this.evidenceDocumentId,
    };
  }
}

function requireText(value: unknown, field: string): string {
  if (!TextRules.isNonEmptyText(value)) {
    throw ClaimError.invalidExternalAuthorization(
      `claim external authorization ${field} must be a non-empty string`,
    );
  }
  return value;
}
