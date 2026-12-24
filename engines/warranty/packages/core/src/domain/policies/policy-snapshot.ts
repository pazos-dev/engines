import { Term } from "../shared/index.js";
import type { PolicyId } from "../shared/index.js";
import type { Direction } from "../shared/index.js";
import { PolicyError } from "./errors.js";
import { WarrantyPolicy } from "./policy.js";
import { POLICY_SNAPSHOT_SCHEMA_VERSION, PolicyRules } from "./rules.js";
import type { PolicyStartsOn, ReplacementPolicy, TrackingMode } from "./rules.js";
import { PolicyCoverage } from "./value-objects/policy-coverage.js";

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
}
