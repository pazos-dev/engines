import { DirectionRules, PolicyId } from "../shared/index.js";
import type { Direction, Term } from "../shared/index.js";
import { PolicyError } from "./errors.js";
import { PolicyRules } from "./rules.js";
import type { PolicyStartsOn, ReplacementPolicy } from "./rules.js";
import type { PolicyCoverage } from "./value-objects/policy-coverage.js";

export interface WarrantyPolicyProps {
  readonly id: unknown;
  readonly name: unknown;
  readonly description?: unknown;
  readonly direction: unknown;
  readonly startsOn: unknown;
  readonly term: unknown;
  readonly coverage: unknown;
  readonly replacementPolicy: unknown;
  readonly active?: unknown;
}

export interface WarrantyPolicyRehydrateProps extends WarrantyPolicyProps {
  readonly version: unknown;
}

export interface WarrantyPolicyRevision {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly direction?: unknown;
  readonly startsOn?: unknown;
  readonly term?: unknown;
  readonly coverage?: unknown;
  readonly replacementPolicy?: unknown;
}

/**
 * Politica reutilizable de garantia: condiciones inmutables, version monotona al revisar y
 * baja/reactivacion logica sin perder la version. No decide sobre garantias ya emitidas.
 */
export class WarrantyPolicy {
  readonly id: PolicyId;
  readonly name: string;
  readonly description?: string;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: Term;
  readonly coverage: PolicyCoverage;
  readonly replacementPolicy: ReplacementPolicy;
  readonly active: boolean;
  readonly version: number;

  private constructor(
    id: PolicyId,
    name: string,
    description: string | undefined,
    direction: Direction,
    startsOn: PolicyStartsOn,
    term: Term,
    coverage: PolicyCoverage,
    replacementPolicy: ReplacementPolicy,
    active: boolean,
    version: number,
  ) {
    this.id = id;
    this.name = name;
    if (description !== undefined) {
      this.description = description;
    }
    this.direction = direction;
    this.startsOn = startsOn;
    this.term = term;
    this.coverage = coverage;
    this.replacementPolicy = replacementPolicy;
    this.active = active;
    this.version = version;
    Object.freeze(this);
  }

  static create(props: WarrantyPolicyProps): WarrantyPolicy {
    return WarrantyPolicy.construct(props, 1);
  }

  /** Reconstruye una politica ya persistida conservando su version monotona. */
  static rehydrate(props: WarrantyPolicyRehydrateProps): WarrantyPolicy {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PolicyError.invalidPolicy("policy props must be an object");
    }
    return WarrantyPolicy.construct(props, PolicyRules.requireVersion(props.version));
  }

  private static construct(props: WarrantyPolicyProps, version: number): WarrantyPolicy {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PolicyError.invalidPolicy("policy props must be an object");
    }

    const id = requirePolicyId(props.id);
    const direction = DirectionRules.parse(props.direction);
    const startsOn = PolicyRules.parseStartsOn(props.startsOn);
    const term = PolicyRules.requireTerm(props.term);
    const coverage = PolicyRules.requireCoverage(props.coverage);
    const replacementPolicy = PolicyRules.parseReplacementPolicy(props.replacementPolicy);
    const active = props.active === undefined ? true : PolicyRules.requireActive(props.active);

    return new WarrantyPolicy(
      id,
      PolicyRules.requireName(props.name),
      PolicyRules.optionalDescription(props.description),
      direction,
      startsOn,
      term,
      coverage,
      replacementPolicy,
      active,
      version,
    );
  }

  revise(changes: WarrantyPolicyRevision): WarrantyPolicy {
    if (typeof changes !== "object" || changes === null || Array.isArray(changes)) {
      throw PolicyError.invalidPolicy("policy revision must be an object");
    }

    const name = changes.name === undefined ? this.name : PolicyRules.requireName(changes.name);
    const description =
      changes.description === undefined
        ? this.description
        : PolicyRules.optionalDescription(changes.description);
    const direction =
      changes.direction === undefined ? this.direction : DirectionRules.parse(changes.direction);
    const startsOn =
      changes.startsOn === undefined ? this.startsOn : PolicyRules.parseStartsOn(changes.startsOn);
    const term = changes.term === undefined ? this.term : PolicyRules.requireTerm(changes.term);
    const coverage =
      changes.coverage === undefined
        ? this.coverage
        : PolicyRules.requireCoverage(changes.coverage);
    const replacementPolicy =
      changes.replacementPolicy === undefined
        ? this.replacementPolicy
        : PolicyRules.parseReplacementPolicy(changes.replacementPolicy);

    return new WarrantyPolicy(
      this.id,
      name,
      description,
      direction,
      startsOn,
      term,
      coverage,
      replacementPolicy,
      this.active,
      this.version + 1,
    );
  }

  withActive(active: boolean): WarrantyPolicy {
    // Baja y reactivacion avanzan la version para que la concurrencia optimista detecte carreras.
    return new WarrantyPolicy(
      this.id,
      this.name,
      this.description,
      this.direction,
      this.startsOn,
      this.term,
      this.coverage,
      this.replacementPolicy,
      PolicyRules.requireActive(active),
      this.version + 1,
    );
  }

  activate(): WarrantyPolicy {
    return this.withActive(true);
  }

  deactivate(): WarrantyPolicy {
    return this.withActive(false);
  }
}

function requirePolicyId(value: unknown): PolicyId {
  if (!(value instanceof PolicyId)) {
    throw PolicyError.invalidPolicy("policy id must be a PolicyId");
  }
  return value;
}
