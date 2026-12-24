import {
  PolicyId,
  PolicyRules,
  Term,
  WarrantyPolicy,
  WarrantyPolicySnapshot,
  PolicyCoverage,
  PolicyError,
} from "../../domain/index.js";
import type { IdGenerator } from "../shared/index.js";
import type { WarrantyPolicyRevision } from "../../domain/index.js";
import type { WarrantyPolicyStore } from "./ports.js";
import { PolicyApplicationError } from "./errors.js";
import { policySnapshotToDto, policyToDto } from "./mappers.js";
import type {
  CreatePolicyInput,
  CreatePolicySnapshotInput,
  PolicyCoverageInput,
  PolicyDto,
  PolicySnapshotDto,
  PolicyTermDto,
  RevisePolicyInput,
} from "./dto.js";

export interface PolicyCommandsOptions {
  readonly idGenerator: IdGenerator;
}

/** Comandos de politicas versionadas, su ciclo de vida y snapshots congelados. */
export class PolicyCommands {
  readonly #store: WarrantyPolicyStore;
  readonly #idGenerator: IdGenerator;

  constructor(store: WarrantyPolicyStore, options: PolicyCommandsOptions) {
    this.#store = store;
    this.#idGenerator = options.idGenerator;
  }

  async createPolicy(input: CreatePolicyInput): Promise<PolicyDto> {
    requireCommandObject(input, "createPolicy");
    const id =
      input.id === undefined ? PolicyId.from(this.#idGenerator.newId()) : PolicyId.from(input.id);
    const policy = WarrantyPolicy.create({
      id,
      name: input.name,
      description: input.description,
      direction: input.direction,
      startsOn: input.startsOn,
      term: toTerm(input.term),
      coverage: toCoverage(input.coverage),
      replacementPolicy: input.replacementPolicy,
      active: input.active,
    });

    return this.#store.run(this.#store.scope, async () => {
      await this.#store.policies.insert(policy);
      return policyToDto(policy);
    });
  }

  async revisePolicy(input: RevisePolicyInput): Promise<PolicyDto> {
    requireCommandObject(input, "revisePolicy");
    const policyId = PolicyId.from(input.policyId);
    const expectedVersion = optionalVersion(input.expectedVersion);
    const changes: WarrantyPolicyRevision = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.direction !== undefined ? { direction: input.direction } : {}),
      ...(input.startsOn !== undefined ? { startsOn: input.startsOn } : {}),
      ...(input.term !== undefined ? { term: toTerm(input.term) } : {}),
      ...(input.coverage !== undefined ? { coverage: toCoverage(input.coverage) } : {}),
      ...(input.replacementPolicy !== undefined
        ? { replacementPolicy: input.replacementPolicy }
        : {}),
    };

    return this.#store.run(this.#store.scope, async () => {
      const current = await this.#store.policies.findById(policyId);
      if (current === null) {
        throw PolicyApplicationError.policyNotFound(policyId.value);
      }
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        throw PolicyApplicationError.policyVersionConflict(
          policyId.value,
          expectedVersion,
          current.version,
        );
      }
      const revised = current.revise(changes);
      await this.#store.policies.update(revised, current.version);
      return policyToDto(revised);
    });
  }

  async activatePolicy(policyIdInput: string, expectedVersion?: number): Promise<PolicyDto> {
    return this.#setPolicyActive(policyIdInput, true, expectedVersion);
  }

  async deactivatePolicy(policyIdInput: string, expectedVersion?: number): Promise<PolicyDto> {
    return this.#setPolicyActive(policyIdInput, false, expectedVersion);
  }

  async createPolicySnapshot(input: CreatePolicySnapshotInput): Promise<PolicySnapshotDto> {
    requireCommandObject(input, "createPolicySnapshot");
    const policyId = PolicyId.from(input.policyId);
    const tracking = PolicyRules.parseTrackingMode(input.tracking);

    return this.#store.run(this.#store.scope, async () => {
      const policy = await this.#store.policies.findById(policyId);
      if (policy === null) {
        throw PolicyApplicationError.policyNotFound(policyId.value);
      }
      const existing = await this.#store.snapshots.findByVersion(
        policyId,
        policy.version,
        tracking,
      );
      if (existing !== null) {
        return policySnapshotToDto(existing);
      }
      if (!policy.active) {
        throw PolicyApplicationError.policyInactive(policyId.value);
      }
      const snapshot = WarrantyPolicySnapshot.capture(policy, tracking);
      const stored = await this.#store.snapshots.insertOrGet(snapshot);
      return policySnapshotToDto(stored);
    });
  }

  async #setPolicyActive(
    policyIdInput: string,
    active: boolean,
    expectedVersionInput: number | undefined,
  ): Promise<PolicyDto> {
    const policyId = PolicyId.from(policyIdInput);
    const expectedVersion = optionalVersion(expectedVersionInput);
    return this.#store.run(this.#store.scope, async () => {
      const current = await this.#store.policies.findById(policyId);
      if (current === null) {
        throw PolicyApplicationError.policyNotFound(policyId.value);
      }
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        throw PolicyApplicationError.policyVersionConflict(
          policyId.value,
          expectedVersion,
          current.version,
        );
      }
      const updated = active ? current.activate() : current.deactivate();
      await this.#store.policies.update(updated, current.version);
      return policyToDto(updated);
    });
  }
}

function requireCommandObject(value: unknown, command: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw PolicyApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function optionalVersion(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  return PolicyRules.requireVersion(value);
}

function toTerm(value: PolicyTermDto | undefined): Term {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw PolicyError.invalidTerm("policy term must be an object with length and unit");
  }
  return new Term(value.length, value.unit);
}

function toCoverage(value: PolicyCoverageInput | undefined): PolicyCoverage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw PolicyError.invalidCoverage();
  }
  return new PolicyCoverage({
    description: value.description,
    inclusions: value.inclusions,
    exclusions: value.exclusions,
  });
}
