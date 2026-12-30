import {
  CounterpartyId,
  DirectionRules,
  PolicyId,
  PolicyRules,
  SellableId,
} from "../../domain/index.js";
import type { WarrantyPolicy } from "../../domain/index.js";
import { runWithReadSnapshot } from "../shared/ports.js";
import { PolicyApplicationError } from "./errors.js";
import { policySnapshotToDto, policyToDto } from "./mappers.js";
import type { WarrantyPolicyStore } from "./ports.js";
import type {
  ApplicableAssignmentDto,
  ApplicablePolicyDto,
  GetApplicablePoliciesInput,
  GetPolicySnapshotInput,
  ListPoliciesFilter,
  PolicyDto,
  PolicySnapshotDto,
} from "./dto.js";

/** Consultas de politicas, su aplicabilidad por direccion y snapshots historicos. */
export class PolicyQueries {
  readonly #store: WarrantyPolicyStore;

  constructor(store: WarrantyPolicyStore) {
    this.#store = store;
  }

  async getPolicy(policyIdInput: string): Promise<PolicyDto | null> {
    const policyId = PolicyId.from(policyIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const policy = await this.#store.policies.findById(policyId);
      return policy === null ? null : policyToDto(policy);
    });
  }

  async listPolicies(filter: ListPoliciesFilter = {}): Promise<readonly PolicyDto[]> {
    if (typeof filter !== "object" || filter === null || Array.isArray(filter)) {
      throw PolicyApplicationError.invalidQuery("listPolicies filter must be an object");
    }
    const direction =
      filter.direction === undefined ? undefined : DirectionRules.parse(filter.direction);
    if (filter.activeOnly !== undefined && typeof filter.activeOnly !== "boolean") {
      throw PolicyApplicationError.invalidQuery("activeOnly must be a boolean");
    }
    const sellableId =
      filter.sellableId === undefined ? undefined : SellableId.from(filter.sellableId);

    return runWithReadSnapshot(this.#store, async () => {
      let policyIds: readonly PolicyId[] | undefined;
      if (sellableId !== undefined) {
        const assignments = await this.#store.assignments.findBySellable(sellableId);
        const unique = new Map<string, PolicyId>();
        for (const assignment of assignments) {
          unique.set(assignment.policyId.value, assignment.policyId);
        }
        policyIds = [...unique.values()];
        if (policyIds.length === 0) {
          return [];
        }
      }
      const policies = await this.#store.policies.list({
        ...(direction !== undefined ? { direction } : {}),
        ...(filter.activeOnly !== undefined ? { activeOnly: filter.activeOnly } : {}),
        ...(policyIds !== undefined ? { policyIds } : {}),
      });
      return policies.map((policy) => policyToDto(policy));
    });
  }

  async getApplicablePolicies(
    input: GetApplicablePoliciesInput,
  ): Promise<readonly ApplicablePolicyDto[]> {
    requireQueryObject(input, "getApplicablePolicies");
    const direction = DirectionRules.parse(input.direction);
    const sellableId = SellableId.from(input.sellableId);
    const counterpartyId =
      input.counterpartyId === undefined || input.counterpartyId === null
        ? undefined
        : CounterpartyId.from(input.counterpartyId);

    return runWithReadSnapshot(this.#store, async () => {
      const assignments = await this.#store.assignments.findBySellable(sellableId);
      const resolved = new Map<string, WarrantyPolicy | null>();
      const grouped = new Map<string, GroupedCandidate>();

      for (const assignment of assignments) {
        if (!assignment.active) {
          continue;
        }
        if (!matchesCounterparty(assignment.counterpartyId, counterpartyId)) {
          continue;
        }
        let policy = resolved.get(assignment.policyId.value);
        if (policy === undefined) {
          policy = await this.#store.policies.findById(assignment.policyId);
          resolved.set(assignment.policyId.value, policy);
        }
        if (policy === null || !policy.active || policy.direction !== direction) {
          continue;
        }
        let group = grouped.get(policy.id.value);
        if (group === undefined) {
          group = { policy, assignments: [] };
          grouped.set(policy.id.value, group);
        }
        group.assignments.push({
          assignmentId: assignment.id.value,
          specificity: assignment.counterpartyId === undefined ? "general" : "counterparty",
        });
      }

      return [...grouped.values()]
        .toSorted((left, right) => compareText(left.policy.id.value, right.policy.id.value))
        .map((group) => ({
          policy: policyToDto(group.policy),
          assignments: group.assignments.toSorted((left, right) =>
            compareText(left.assignmentId, right.assignmentId),
          ),
        }));
    });
  }

  async getPolicySnapshot(input: GetPolicySnapshotInput): Promise<PolicySnapshotDto | null> {
    requireQueryObject(input, "getPolicySnapshot");
    const policyId = PolicyId.from(input.policyId);
    const policyVersion = PolicyRules.requireVersion(input.policyVersion);
    const tracking = PolicyRules.parseTrackingMode(input.tracking);
    return runWithReadSnapshot(this.#store, async () => {
      const snapshot = await this.#store.snapshots.findByVersion(policyId, policyVersion, tracking);
      return snapshot === null ? null : policySnapshotToDto(snapshot);
    });
  }
}

interface GroupedCandidate {
  readonly policy: WarrantyPolicy;
  readonly assignments: ApplicableAssignmentDto[];
}

function matchesCounterparty(
  assignmentCounterparty: CounterpartyId | undefined,
  queriedCounterparty: CounterpartyId | undefined,
): boolean {
  if (queriedCounterparty === undefined) {
    return assignmentCounterparty === undefined;
  }
  return assignmentCounterparty === undefined || assignmentCounterparty.equals(queriedCounterparty);
}

function requireQueryObject(value: unknown, query: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw PolicyApplicationError.invalidQuery(`${query} input must be an object`);
  }
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
