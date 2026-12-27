import { Quantity } from "../shared/index.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { ExecutionError } from "./errors.js";
import type { ResolutionEffect, ResolutionLineKind } from "../resolutions/index.js";
import {
  executionReferenceContractFor,
  isExecutableExecutionKind,
} from "./execution-reference-contract.js";
import type { ExecutionReference } from "./execution-reference.js";

const LINE_KINDS = ["repair", "replacement", "refund", "reject", "other"] as const;

/** Reglas de validacion de ejecuciones: linea ejecutable, efecto permitido, cantidad e instantes. */
export class ExecutionRules {
  private constructor() {}

  static requireId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ExecutionError.invalidId();
    }
    return value;
  }

  static requireRevision(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw ExecutionError.invalidRevision();
    }
    return value;
  }

  static requireLineId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ExecutionError.invalidLineId();
    }
    return value;
  }

  static parseKind(value: unknown): ResolutionLineKind {
    if (
      value === "repair" ||
      value === "replacement" ||
      value === "refund" ||
      value === "reject" ||
      value === "other"
    ) {
      return value;
    }
    throw ExecutionError.invalidKind();
  }

  static resolveEffect(kind: ResolutionLineKind, value: unknown): ResolutionEffect {
    if (kind === "reject") {
      throw ExecutionError.rejectNotExecutable();
    }
    const supplied =
      value === undefined || value === null ? undefined : parseEffectValue(value, kind);
    if (kind === "repair") {
      if (supplied !== undefined && supplied !== "preserve") {
        throw ExecutionError.effectNotAllowed(kind, supplied);
      }
      return "preserve";
    }
    if (kind === "replacement") {
      if (supplied !== undefined && supplied !== "transfer") {
        throw ExecutionError.effectNotAllowed(kind, supplied);
      }
      return "transfer";
    }
    if (supplied === undefined) {
      if (kind === "other") {
        throw ExecutionError.invalidEffect("other execution requires an explicit effect");
      }
      return "preserve";
    }
    if (supplied !== "preserve" && supplied !== "terminate") {
      throw ExecutionError.effectNotAllowed(kind, supplied);
    }
    return supplied;
  }

  static assertReferenceContract(kind: ResolutionLineKind, reference: ExecutionReference): void {
    if (!isExecutableExecutionKind(kind)) {
      return;
    }
    const expected = executionReferenceContractFor(kind);
    if (reference.source !== expected.source || reference.resourceType !== expected.resourceType) {
      throw ExecutionError.referenceContractViolation(
        kind,
        reference.source,
        reference.resourceType,
        expected.source,
        expected.resourceType,
      );
    }
  }

  static requireQuantity(value: unknown): Quantity {
    if (value instanceof Quantity) {
      return value;
    }
    if (typeof value !== "string") {
      throw ExecutionError.invalidQuantity();
    }
    try {
      return Quantity.fromDecimal(value);
    } catch {
      throw ExecutionError.invalidQuantity();
    }
  }

  static parseOccurredAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => ExecutionError.invalidOccurredAt());
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => ExecutionError.invalidRecordedAt());
  }

  static optionalText(value: unknown, invalid: () => ExecutionError): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw invalid();
    }
    return value;
  }
}

function parseEffectValue(value: unknown, kind: ResolutionLineKind): ResolutionEffect {
  if (value === "preserve" || value === "transfer" || value === "terminate") {
    return value;
  }
  throw ExecutionError.invalidEffect(`execution kind ${kind} has an unsupported effect`);
}

export function isResolutionLineKind(value: string): value is ResolutionLineKind {
  return (LINE_KINDS as readonly string[]).includes(value);
}
