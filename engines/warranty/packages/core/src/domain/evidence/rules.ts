import { InstantRules } from "../shared/index.js";
import { TextRules } from "../shared/rules/text.js";
import { EvidenceError } from "./errors.js";

export const EVIDENCE_KINDS = Object.freeze([
  "purchase-proof",
  "photo",
  "video",
  "technical-report",
  "serial-proof",
  "other",
] as const);

export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** Reglas de validacion de referencias de evidencia y de su retiro auditado. */
export class EvidenceRules {
  private constructor() {}

  static isKind(value: unknown): value is EvidenceKind {
    return (
      value === "purchase-proof" ||
      value === "photo" ||
      value === "video" ||
      value === "technical-report" ||
      value === "serial-proof" ||
      value === "other"
    );
  }

  static parseKind(value: unknown): EvidenceKind {
    if (!EvidenceRules.isKind(value)) {
      throw EvidenceError.invalidKind();
    }
    return value;
  }

  static requireDocumentId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw EvidenceError.invalidDocumentId();
    }
    return value;
  }

  static optionalDescription(value: unknown): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw EvidenceError.invalidDescription();
    }
    return value;
  }

  static parseAddedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => EvidenceError.invalidAddedAt());
  }

  static parseRemovedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => EvidenceError.invalidRemovedAt());
  }

  static requireActorId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw EvidenceError.invalidActorId();
    }
    return value;
  }

  static requireRemovalReason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw EvidenceError.invalidRemovalReason();
    }
    return value;
  }
}
