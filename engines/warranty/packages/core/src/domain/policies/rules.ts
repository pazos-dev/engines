import { PolicyError } from "./errors.js";
import { Term } from "../shared/index.js";
import { TextRules } from "../shared/rules/text.js";
import { PolicyCoverage } from "./value-objects/policy-coverage.js";

/** Disparadores aprobados para el inicio de una garantia. */
export const POLICY_STARTS_ON = Object.freeze([
  "invoice",
  "delivery",
  "activation",
  "manual",
] as const);

export type PolicyStartsOn = (typeof POLICY_STARTS_ON)[number];

/** Politicas de continuidad de cobertura ante un reemplazo. */
export const REPLACEMENT_POLICIES = Object.freeze(["remaining", "restart", "manual"] as const);

export type ReplacementPolicy = (typeof REPLACEMENT_POLICIES)[number];

/** Forma de seguimiento del sujeto de una garantia. */
export const TRACKING_MODES = Object.freeze(["quantity", "unit"] as const);

export type TrackingMode = (typeof TRACKING_MODES)[number];

/** Version del esquema del snapshot, independiente de la version de la politica. */
export const POLICY_SNAPSHOT_SCHEMA_VERSION = 1;

/** Reglas de validacion de los campos de una politica y de su snapshot. */
export class PolicyRules {
  private constructor() {}

  static isStartsOn(value: unknown): value is PolicyStartsOn {
    return (
      value === "invoice" || value === "delivery" || value === "activation" || value === "manual"
    );
  }

  static parseStartsOn(value: unknown): PolicyStartsOn {
    if (!PolicyRules.isStartsOn(value)) {
      throw PolicyError.invalidStartsOn();
    }
    return value;
  }

  static isReplacementPolicy(value: unknown): value is ReplacementPolicy {
    return value === "remaining" || value === "restart" || value === "manual";
  }

  static parseReplacementPolicy(value: unknown): ReplacementPolicy {
    if (!PolicyRules.isReplacementPolicy(value)) {
      throw PolicyError.invalidReplacementPolicy();
    }
    return value;
  }

  static isTrackingMode(value: unknown): value is TrackingMode {
    return value === "quantity" || value === "unit";
  }

  static parseTrackingMode(value: unknown): TrackingMode {
    if (!PolicyRules.isTrackingMode(value)) {
      throw PolicyError.invalidTracking();
    }
    return value;
  }

  static requireName(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw PolicyError.invalidName();
    }
    return value;
  }

  static optionalDescription(value: unknown): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw PolicyError.invalidDescription();
    }
    return value;
  }

  static requireActive(value: unknown): boolean {
    if (typeof value !== "boolean") {
      throw PolicyError.invalidActive();
    }
    return value;
  }

  static requireVersion(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
      throw PolicyError.invalidVersion();
    }
    return value;
  }

  static requireSchemaVersion(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
      throw PolicyError.invalidSnapshot("policy snapshot schemaVersion must be a positive integer");
    }
    return value;
  }

  static requireTerm(value: unknown): Term {
    if (!(value instanceof Term)) {
      throw PolicyError.invalidTerm();
    }
    return value;
  }

  static requireCoverage(value: unknown): PolicyCoverage {
    if (!(value instanceof PolicyCoverage)) {
      throw PolicyError.invalidCoverage();
    }
    return value;
  }
}
