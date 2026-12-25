import { DirectionRules, PolicyId, Term } from "../shared/index.js";
import type { Direction } from "../shared/index.js";
import { TextRules } from "../shared/rules/text.js";
import { PolicyError } from "./errors.js";
import { WarrantyPolicy } from "./policy.js";
import { POLICY_SNAPSHOT_SCHEMA_VERSION, PolicyRules } from "./rules.js";
import type { PolicyStartsOn, ReplacementPolicy, TrackingMode } from "./rules.js";
import { PolicyCoverage } from "./value-objects/policy-coverage.js";

/** Props persistidas de un snapshot congelado, incluido su propio schemaVersion. */
export interface WarrantyPolicySnapshotRehydrateProps {
  readonly policyId?: unknown;
  readonly policyVersion?: unknown;
  readonly schemaVersion: unknown;
  readonly name: unknown;
  readonly description?: unknown;
  readonly direction: unknown;
  readonly startsOn: unknown;
  readonly term: unknown;
  readonly coverage: unknown;
  readonly replacementPolicy: unknown;
  readonly tracking: unknown;
  readonly customActorId?: unknown;
  readonly customReason?: unknown;
}

/** Condiciones para un snapshot a medida sin politica ficticia; exige autorizacion. */
export interface WarrantyCustomSnapshotProps {
  readonly name: unknown;
  readonly description?: unknown;
  readonly direction: unknown;
  readonly startsOn: unknown;
  readonly term: unknown;
  readonly coverage: unknown;
  readonly replacementPolicy: unknown;
  readonly tracking: unknown;
  readonly actorId: unknown;
  readonly reason: unknown;
}

/** Representacion JSON estable para persistir un snapshot congelado dentro de un grant. */
export interface WarrantyPolicySnapshotJSON {
  readonly policyId?: string;
  readonly policyVersion?: number;
  readonly schemaVersion: number;
  readonly name: string;
  readonly description?: string;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: { readonly length: number; readonly unit: string };
  readonly coverage: {
    readonly description: string;
    readonly inclusions: readonly string[];
    readonly exclusions: readonly string[];
  };
  readonly replacementPolicy: ReplacementPolicy;
  readonly tracking: TrackingMode;
  readonly customActorId?: string;
  readonly customReason?: string;
}

/**
 * Copia congelada de las condiciones de una politica en una version y forma de seguimiento, o de
 * condiciones a medida autorizadas sin policy ficticia. Se captura una sola vez y nunca se
 * recalcula desde la politica actual.
 */
export class WarrantyPolicySnapshot {
  readonly policyId?: PolicyId;
  readonly policyVersion?: number;
  readonly schemaVersion: number;
  readonly name: string;
  readonly description?: string;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: Term;
  readonly coverage: PolicyCoverage;
  readonly replacementPolicy: ReplacementPolicy;
  readonly tracking: TrackingMode;
  readonly customActorId?: string;
  readonly customReason?: string;

  private constructor(
    policyId: PolicyId | undefined,
    policyVersion: number | undefined,
    schemaVersion: number,
    name: string,
    description: string | undefined,
    direction: Direction,
    startsOn: PolicyStartsOn,
    term: Term,
    coverage: PolicyCoverage,
    replacementPolicy: ReplacementPolicy,
    tracking: TrackingMode,
    customActorId: string | undefined,
    customReason: string | undefined,
  ) {
    if (policyId !== undefined) {
      this.policyId = policyId;
    }
    if (policyVersion !== undefined) {
      this.policyVersion = policyVersion;
    }
    this.schemaVersion = schemaVersion;
    this.name = name;
    if (description !== undefined) {
      this.description = description;
    }
    this.direction = direction;
    this.startsOn = startsOn;
    this.term = term;
    this.coverage = coverage;
    this.replacementPolicy = replacementPolicy;
    this.tracking = tracking;
    if (customActorId !== undefined) {
      this.customActorId = customActorId;
    }
    if (customReason !== undefined) {
      this.customReason = customReason;
    }
    Object.freeze(this);
  }

  static capture(policy: unknown, tracking: unknown): WarrantyPolicySnapshot {
    if (!(policy instanceof WarrantyPolicy)) {
      throw PolicyError.invalidSnapshot("policy snapshot requires a WarrantyPolicy");
    }
    const mode = PolicyRules.parseTrackingMode(tracking);
    return new WarrantyPolicySnapshot(
      policy.id,
      policy.version,
      POLICY_SNAPSHOT_SCHEMA_VERSION,
      policy.name,
      policy.description,
      policy.direction,
      policy.startsOn,
      new Term(policy.term.length, policy.term.unit),
      new PolicyCoverage({
        description: policy.coverage.description,
        inclusions: policy.coverage.inclusions,
        exclusions: policy.coverage.exclusions,
      }),
      policy.replacementPolicy,
      mode,
      undefined,
      undefined,
    );
  }

  /** Snapshot de condiciones a medida autorizadas; no crea ni referencia una politica. */
  static custom(props: WarrantyCustomSnapshotProps): WarrantyPolicySnapshot {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PolicyError.invalidSnapshot("custom policy snapshot props must be an object");
    }
    if (!TextRules.isNonEmptyText(props.actorId)) {
      throw PolicyError.invalidSnapshot("custom policy snapshot requires a non-empty actorId");
    }
    if (!TextRules.isNonEmptyText(props.reason)) {
      throw PolicyError.invalidSnapshot("custom policy snapshot requires a non-empty reason");
    }
    return new WarrantyPolicySnapshot(
      undefined,
      undefined,
      POLICY_SNAPSHOT_SCHEMA_VERSION,
      PolicyRules.requireName(props.name),
      PolicyRules.optionalDescription(props.description),
      DirectionRules.parse(props.direction),
      PolicyRules.parseStartsOn(props.startsOn),
      PolicyRules.requireTerm(props.term),
      PolicyRules.requireCoverage(props.coverage),
      PolicyRules.parseReplacementPolicy(props.replacementPolicy),
      PolicyRules.parseTrackingMode(props.tracking),
      props.actorId,
      props.reason,
    );
  }

  equals(other: WarrantyPolicySnapshot): boolean {
    return (
      other instanceof WarrantyPolicySnapshot &&
      sameOptionalId(this.policyId, other.policyId) &&
      this.policyVersion === other.policyVersion &&
      this.schemaVersion === other.schemaVersion &&
      this.name === other.name &&
      this.description === other.description &&
      this.direction === other.direction &&
      this.startsOn === other.startsOn &&
      this.term.equals(other.term) &&
      this.coverage.equals(other.coverage) &&
      this.replacementPolicy === other.replacementPolicy &&
      this.tracking === other.tracking &&
      this.customActorId === other.customActorId &&
      this.customReason === other.customReason
    );
  }

  toJSON(): WarrantyPolicySnapshotJSON {
    return {
      ...(this.policyId !== undefined ? { policyId: this.policyId.value } : {}),
      ...(this.policyVersion !== undefined ? { policyVersion: this.policyVersion } : {}),
      schemaVersion: this.schemaVersion,
      name: this.name,
      ...(this.description !== undefined ? { description: this.description } : {}),
      direction: this.direction,
      startsOn: this.startsOn,
      term: { length: this.term.length, unit: this.term.unit },
      coverage: {
        description: this.coverage.description,
        inclusions: [...this.coverage.inclusions],
        exclusions: [...this.coverage.exclusions],
      },
      replacementPolicy: this.replacementPolicy,
      tracking: this.tracking,
      ...(this.customActorId !== undefined ? { customActorId: this.customActorId } : {}),
      ...(this.customReason !== undefined ? { customReason: this.customReason } : {}),
    };
  }

  /** Reconstruye un snapshot persistido sin recalcularlo desde la politica actual. */
  static rehydrate(props: WarrantyPolicySnapshotRehydrateProps): WarrantyPolicySnapshot {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PolicyError.invalidSnapshot("policy snapshot props must be an object");
    }
    const hasPolicyId = props.policyId !== undefined && props.policyId !== null;
    const hasPolicyVersion = props.policyVersion !== undefined && props.policyVersion !== null;
    if (hasPolicyId && !(props.policyId instanceof PolicyId)) {
      throw PolicyError.invalidSnapshot("policy snapshot policyId must be a PolicyId");
    }
    if (hasPolicyId !== hasPolicyVersion) {
      throw PolicyError.invalidSnapshot(
        "policy snapshot requires both policyId and policyVersion or neither",
      );
    }
    const policyVersion = hasPolicyVersion
      ? PolicyRules.requireVersion(props.policyVersion)
      : undefined;
    const customActorId = optionalCustomText(props.customActorId, "customActorId");
    const customReason = optionalCustomText(props.customReason, "customReason");
    if (hasPolicyId && (customActorId !== undefined || customReason !== undefined)) {
      throw PolicyError.invalidSnapshot("policy snapshot cannot carry custom authorization");
    }
    if (!hasPolicyId) {
      if (customActorId === undefined || customReason === undefined) {
        throw PolicyError.invalidSnapshot(
          "custom policy snapshot requires customActorId and customReason",
        );
      }
    }
    let policyId: PolicyId | undefined;
    if (hasPolicyId && props.policyId instanceof PolicyId) {
      policyId = props.policyId;
    }
    return new WarrantyPolicySnapshot(
      policyId,
      policyVersion,
      PolicyRules.requireSchemaVersion(props.schemaVersion),
      PolicyRules.requireName(props.name),
      PolicyRules.optionalDescription(props.description),
      DirectionRules.parse(props.direction),
      PolicyRules.parseStartsOn(props.startsOn),
      PolicyRules.requireTerm(props.term),
      PolicyRules.requireCoverage(props.coverage),
      PolicyRules.parseReplacementPolicy(props.replacementPolicy),
      PolicyRules.parseTrackingMode(props.tracking),
      customActorId,
      customReason,
    );
  }

  /** Parsea la forma JSONB que guarda un grant, construyendo los value objects del dominio. */
  static fromJSON(value: unknown): WarrantyPolicySnapshot {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw PolicyError.invalidSnapshot("policy snapshot JSON must be an object");
    }
    const record = value as Record<string, unknown>;
    const policyId =
      typeof record.policyId === "string"
        ? PolicyId.from(record.policyId)
        : record.policyId === undefined
          ? undefined
          : null;
    if (policyId === null) {
      throw PolicyError.invalidSnapshot("policy snapshot policyId must be a string when present");
    }
    const term = record.term;
    if (typeof term !== "object" || term === null || Array.isArray(term)) {
      throw PolicyError.invalidSnapshot("policy snapshot term must be an object");
    }
    const termRecord = term as Record<string, unknown>;
    const coverage = record.coverage;
    if (typeof coverage !== "object" || coverage === null || Array.isArray(coverage)) {
      throw PolicyError.invalidSnapshot("policy snapshot coverage must be an object");
    }
    const coverageRecord = coverage as Record<string, unknown>;
    if (!Array.isArray(coverageRecord.inclusions) || !Array.isArray(coverageRecord.exclusions)) {
      throw PolicyError.invalidSnapshot("policy snapshot coverage lists must be arrays");
    }
    return WarrantyPolicySnapshot.rehydrate({
      ...(policyId !== undefined ? { policyId } : {}),
      ...(record.policyVersion !== undefined ? { policyVersion: record.policyVersion } : {}),
      schemaVersion: record.schemaVersion,
      name: record.name,
      ...(record.description !== undefined ? { description: record.description } : {}),
      direction: record.direction,
      startsOn: record.startsOn,
      term: new Term(termRecord.length, termRecord.unit),
      coverage: new PolicyCoverage({
        description: requireText(coverageRecord.description),
        inclusions: stringList(coverageRecord.inclusions, "inclusions"),
        exclusions: stringList(coverageRecord.exclusions, "exclusions"),
      }),
      replacementPolicy: record.replacementPolicy,
      tracking: record.tracking,
      ...(record.customActorId !== undefined ? { customActorId: record.customActorId } : {}),
      ...(record.customReason !== undefined ? { customReason: record.customReason } : {}),
    });
  }
}

function sameOptionalId(left: PolicyId | undefined, right: PolicyId | undefined): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.equals(right);
}

function optionalCustomText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!TextRules.isNonEmptyText(value)) {
    throw PolicyError.invalidSnapshot(`custom policy snapshot ${field} must be non-empty text`);
  }
  return value;
}

function requireText(value: unknown): string {
  if (typeof value !== "string") {
    throw PolicyError.invalidSnapshot("coverage description must be a string");
  }
  return value;
}

function stringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw PolicyError.invalidSnapshot(`coverage ${field} must be an array`);
  }
  return value.map((item) => {
    if (typeof item !== "string") {
      throw PolicyError.invalidSnapshot(`coverage ${field} must contain strings`);
    }
    return item;
  });
}
