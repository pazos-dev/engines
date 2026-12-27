import { Quantity } from "../shared/index.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { ResolutionError } from "./errors.js";

export const RESOLUTION_LINE_KINDS = Object.freeze([
  "repair",
  "replacement",
  "refund",
  "reject",
  "other",
] as const);

export type ResolutionLineKind = (typeof RESOLUTION_LINE_KINDS)[number];

export const RESOLUTION_EFFECTS = Object.freeze(["preserve", "transfer", "terminate"] as const);

export type ResolutionEffect = (typeof RESOLUTION_EFFECTS)[number];

const ALLOWED_EFFECTS: Readonly<Record<ResolutionLineKind, readonly ResolutionEffect[]>> =
  Object.freeze({
    repair: Object.freeze(["preserve"] as const),
    replacement: Object.freeze(["transfer"] as const),
    reject: Object.freeze(["preserve"] as const),
    refund: Object.freeze(["preserve", "terminate"] as const),
    other: Object.freeze(["preserve", "terminate"] as const),
  });

const DEFAULT_EFFECTS: Readonly<Record<ResolutionLineKind, ResolutionEffect | undefined>> =
  Object.freeze({
    repair: "preserve",
    replacement: "transfer",
    reject: "preserve",
    refund: "preserve",
    other: undefined,
  });

/** Reglas de validacion de lineas de resolucion, sus efectos y revisiones. */
export class ResolutionRules {
  private constructor() {}

  static parseLineKind(value: unknown): ResolutionLineKind {
    if (
      value === "repair" ||
      value === "replacement" ||
      value === "refund" ||
      value === "reject" ||
      value === "other"
    ) {
      return value;
    }
    throw ResolutionError.invalidLineKind();
  }

  static parseEffect(value: unknown): ResolutionEffect {
    if (value === "preserve" || value === "transfer" || value === "terminate") {
      return value;
    }
    throw ResolutionError.invalidEffect();
  }

  static resolveEffect(kind: ResolutionLineKind, value: unknown): ResolutionEffect {
    const supplied =
      value === undefined || value === null ? undefined : ResolutionRules.parseEffect(value);
    const effect = supplied ?? DEFAULT_EFFECTS[kind];
    if (effect === undefined) {
      throw ResolutionError.invalidEffect(
        `resolution line kind ${kind} requires an explicit effect`,
      );
    }
    if (!ALLOWED_EFFECTS[kind].includes(effect)) {
      throw ResolutionError.effectNotAllowed(kind, effect);
    }
    return effect;
  }

  static requireLineId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ResolutionError.invalidLineId();
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (value instanceof Quantity) {
      return value;
    }
    if (typeof value !== "string") {
      throw ResolutionError.invalidQuantity();
    }
    try {
      return Quantity.fromDecimal(value);
    } catch {
      throw ResolutionError.invalidQuantity();
    }
  }

  static requireDescription(kind: ResolutionLineKind, value: unknown): string | undefined {
    if (value === undefined || value === null) {
      if (kind === "reject" || kind === "other") {
        throw ResolutionError.missingLineDescription(kind);
      }
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw ResolutionError.invalidDescription();
    }
    return value;
  }

  static optionalNotes(value: unknown): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw ResolutionError.invalidNotes();
    }
    return value;
  }

  static requireRevision(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw ResolutionError.invalidRevision();
    }
    return value;
  }

  static requireActorId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ResolutionError.invalidActorId();
    }
    return value;
  }

  static requireReason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ResolutionError.invalidReason();
    }
    return value;
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => ResolutionError.invalidRecordedAt());
  }

  static assertUniqueLineIds(lines: readonly { readonly lineId: string }[]): void {
    const seen = new Set<string>();
    for (const line of lines) {
      if (seen.has(line.lineId)) {
        throw ResolutionError.duplicateLineId(line.lineId);
      }
      seen.add(line.lineId);
    }
  }
}
