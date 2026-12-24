import { DirectionRules, PolicyId, Term } from "../shared/index.js";
import type { Direction } from "../shared/index.js";
import { PolicyError } from "./errors.js";
import { WarrantyPolicy } from "./policy.js";
import { POLICY_SNAPSHOT_SCHEMA_VERSION, PolicyRules } from "./rules.js";
import type { PolicyStartsOn, ReplacementPolicy, TrackingMode } from "./rules.js";
import { PolicyCoverage } from "./value-objects/policy-coverage.js";

/** Props persistidas de un snapshot congelado, incluido su propio schemaVersion. */
export interface WarrantyPolicySnapshotRehydrateProps {
  readonly policyId: unknown;
  readonly policyVersion: unknown;
  readonly schemaVersion: unknown;
  readonly name: unknown;
  readonly description?: unknown;
  readonly direction: unknown;
  readonly startsOn: unknown;
  readonly term: unknown;
  readonly coverage: unknown;
  readonly replacementPolicy: unknown;
  readonly tracking: unknown;
}

/**
 * Copia congelada de las condiciones de una politica en una version y forma de seguimiento.
 * Se captura una sola vez y nunca se recalcula desde la politica actual.
 */
export class WarrantyPolicySnapshot {
  readonly policyId: PolicyId;
  readonly policyVersion: number;
  readonly schemaVersion: number;
  readonly name: string;
  readonly description?: string;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: Term;
  readonly coverage: PolicyCoverage;
  readonly replacementPolicy: ReplacementPolicy;
  readonly tracking: TrackingMode;

  private constructor(
    policyId: PolicyId,
    policyVersion: number,
    schemaVersion: number,
    name: string,
    description: string | undefined,
    direction: Direction,
    startsOn: PolicyStartsOn,
    term: Term,
    coverage: PolicyCoverage,
    replacementPolicy: ReplacementPolicy,
    tracking: TrackingMode,
  ) {
    this.policyId = policyId;
    this.policyVersion = policyVersion;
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
    );
  }

  equals(other: WarrantyPolicySnapshot): boolean {
    return (
      other instanceof WarrantyPolicySnapshot &&
      this.policyId.equals(other.policyId) &&
      this.policyVersion === other.policyVersion &&
      this.schemaVersion === other.schemaVersion &&
      this.name === other.name &&
      this.description === other.description &&
      this.direction === other.direction &&
      this.startsOn === other.startsOn &&
      this.term.equals(other.term) &&
      this.coverage.equals(other.coverage) &&
      this.replacementPolicy === other.replacementPolicy &&
      this.tracking === other.tracking
    );
  }

  /** Reconstruye un snapshot persistido sin recalcularlo desde la politica actual. */
  static rehydrate(props: WarrantyPolicySnapshotRehydrateProps): WarrantyPolicySnapshot {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PolicyError.invalidSnapshot("policy snapshot props must be an object");
    }
    if (!(props.policyId instanceof PolicyId)) {
      throw PolicyError.invalidSnapshot("policy snapshot policyId must be a PolicyId");
    }
    return new WarrantyPolicySnapshot(
      props.policyId,
      PolicyRules.requireVersion(props.policyVersion),
      PolicyRules.requireSchemaVersion(props.schemaVersion),
      PolicyRules.requireName(props.name),
      PolicyRules.optionalDescription(props.description),
      DirectionRules.parse(props.direction),
      PolicyRules.parseStartsOn(props.startsOn),
      PolicyRules.requireTerm(props.term),
      PolicyRules.requireCoverage(props.coverage),
      PolicyRules.parseReplacementPolicy(props.replacementPolicy),
      PolicyRules.parseTrackingMode(props.tracking),
    );
  }
}
