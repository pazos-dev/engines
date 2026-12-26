import { Quantity } from "../shared/index.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { ClaimError } from "./errors.js";

export const CLAIM_STATUSES = Object.freeze([
  "open",
  "inReview",
  "approved",
  "inExecution",
  "resolved",
  "rejected",
  "cancelled",
] as const);

export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const CLAIM_TERMINAL_STATUSES = Object.freeze([
  "resolved",
  "rejected",
  "cancelled",
] as const);

export type ClaimTerminalStatus = (typeof CLAIM_TERMINAL_STATUSES)[number];

/** Tabla completa de transiciones permitidas del reclamo (DW6). */
export const CLAIM_TRANSITIONS: Readonly<Record<ClaimStatus, readonly ClaimStatus[]>> =
  Object.freeze({
    open: Object.freeze(["inReview", "cancelled"] as const),
    inReview: Object.freeze(["approved", "rejected", "cancelled"] as const),
    approved: Object.freeze(["inExecution", "resolved", "cancelled"] as const),
    inExecution: Object.freeze(["resolved", "cancelled"] as const),
    resolved: Object.freeze([] as const),
    rejected: Object.freeze([] as const),
    cancelled: Object.freeze([] as const),
  });

/** Reglas de validacion del reclamo, su cantidad, estados y autorizacion externa. */
export class ClaimRules {
  private constructor() {}

  static parseStatus(value: unknown): ClaimStatus {
    if (
      value === "open" ||
      value === "inReview" ||
      value === "approved" ||
      value === "inExecution" ||
      value === "resolved" ||
      value === "rejected" ||
      value === "cancelled"
    ) {
      return value;
    }
    throw ClaimError.invalidStatus();
  }

  static isTerminal(status: ClaimStatus): boolean {
    return status === "resolved" || status === "rejected" || status === "cancelled";
  }

  static canTransition(from: ClaimStatus, to: ClaimStatus): boolean {
    return CLAIM_TRANSITIONS[from].includes(to);
  }

  static requireQuantity(value: unknown, unitSubject = false): Quantity {
    let quantity: Quantity;
    if (value instanceof Quantity) {
      quantity = value;
    } else if (typeof value === "string") {
      try {
        quantity = Quantity.fromDecimal(value);
      } catch {
        throw ClaimError.invalidQuantity();
      }
    } else {
      throw ClaimError.invalidQuantity();
    }
    if (unitSubject && !quantity.isOne) {
      throw ClaimError.invalidQuantity("unit claim quantity must be exactly one");
    }
    return quantity;
  }

  static requireDescription(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ClaimError.invalidDescription();
    }
    return value;
  }

  static requireActorId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ClaimError.invalidActorId();
    }
    return value;
  }

  static requireReason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ClaimError.invalidReason();
    }
    return value;
  }

  static parseOpenedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => ClaimError.invalidOpenedAt());
  }

  static parseTransitionAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => ClaimError.invalidInstant());
  }

  static optionalInstant(value: unknown, invalid: () => ClaimError): Date | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    return InstantRules.parseInstant(value, invalid);
  }

  static optionalText(value: unknown, invalid: () => ClaimError): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw invalid();
    }
    return value;
  }

  static requireVersion(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw ClaimError.invalidVersion();
    }
    return value;
  }
}
