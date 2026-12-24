import { CompanyScope } from "../../domain/index.js";
import type {
  WarrantyPolicy,
  WarrantyPolicyAssignment,
  WarrantyPolicySnapshot,
} from "../../domain/index.js";
import { AssignmentApplicationError } from "../../application/assignments/errors.js";
import type {
  AssignmentInsertResult,
  AssignmentRepository,
} from "../../application/assignments/ports.js";
import { PolicyApplicationError } from "../../application/policies/errors.js";
import type {
  PolicyListCriteria,
  WarrantyPolicyRepository,
  WarrantyPolicySnapshotRepository,
  WarrantyPolicyStore,
} from "../../application/policies/ports.js";

interface MemoryState {
  readonly policies: Map<string, WarrantyPolicy>;
  readonly assignments: Map<string, WarrantyPolicyAssignment>;
  readonly snapshots: Map<string, Map<string, WarrantyPolicySnapshot>>;
}

/**
 * Adaptador funcional en memoria del ambito de una empresa.
 * Cada instancia queda fijada al CompanyScope recibido: serializa operaciones, trabaja sobre una
 * copia transaccional y revierte el estado ante cualquier error. Su `scope` no se puede cambiar.
 */
export class InMemoryWarrantyPolicyStore implements WarrantyPolicyStore {
  readonly policies: WarrantyPolicyRepository;
  readonly assignments: AssignmentRepository;
  readonly snapshots: WarrantyPolicySnapshotRepository;
  readonly #scope: CompanyScope;
  #state: MemoryState;
  #activeState: MemoryState | undefined;
  #queue: Promise<void> = Promise.resolve();

  constructor(scope: CompanyScope) {
    this.#scope = CompanyScope.from(scope);
    this.#state = emptyState();
    this.#activeState = undefined;
    const current = () => this.#activeState ?? this.#state;
    this.policies = createPolicyRepository(current);
    this.assignments = createAssignmentRepository(current);
    this.snapshots = createSnapshotRepository(current);
  }

  get scope(): CompanyScope {
    return this.#scope;
  }

  async run<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    const requested = CompanyScope.from(scope);
    if (!requested.equals(this.#scope)) {
      throw PolicyApplicationError.scopeMismatch();
    }
    if (typeof work !== "function") {
      throw PolicyApplicationError.invalidCommand("unit of work requires a function");
    }

    const result = this.#queue.then(async () => {
      const draft = cloneState(this.#state);
      this.#activeState = draft;
      try {
        const value = await work();
        this.#state = draft;
        return value;
      } finally {
        this.#activeState = undefined;
      }
    });
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function emptyState(): MemoryState {
  return {
    policies: new Map(),
    assignments: new Map(),
    snapshots: new Map(),
  };
}

function cloneState(state: MemoryState): MemoryState {
  const snapshots = new Map<string, Map<string, WarrantyPolicySnapshot>>();
  for (const [policyId, entries] of state.snapshots) {
    snapshots.set(policyId, new Map(entries));
  }
  return {
    policies: new Map(state.policies),
    assignments: new Map(state.assignments),
    snapshots,
  };
}

function createPolicyRepository(current: () => MemoryState): WarrantyPolicyRepository {
  return {
    async insert(policy) {
      const state = current();
      if (state.policies.has(policy.id.value)) {
        throw PolicyApplicationError.policyAlreadyExists(policy.id.value);
      }
      state.policies.set(policy.id.value, policy);
    },
    async update(policy, expectedVersion) {
      const state = current();
      const stored = state.policies.get(policy.id.value);
      if (stored === undefined) {
        throw PolicyApplicationError.policyNotFound(policy.id.value);
      }
      if (stored.version !== expectedVersion) {
        throw PolicyApplicationError.policyVersionConflict(
          policy.id.value,
          expectedVersion,
          stored.version,
        );
      }
      state.policies.set(policy.id.value, policy);
    },
    async findById(id) {
      return current().policies.get(id.value) ?? null;
    },
    async list(criteria: PolicyListCriteria = {}) {
      const wantedIds =
        criteria.policyIds === undefined
          ? undefined
          : new Set(criteria.policyIds.map((id) => id.value));
      return [...current().policies.values()]
        .filter((policy) => !criteria.activeOnly || policy.active)
        .filter(
          (policy) => criteria.direction === undefined || policy.direction === criteria.direction,
        )
        .filter((policy) => wantedIds === undefined || wantedIds.has(policy.id.value))
        .toSorted((left, right) => compareText(left.id.value, right.id.value));
    },
  };
}

function createSnapshotRepository(current: () => MemoryState): WarrantyPolicySnapshotRepository {
  return {
    async insertOrGet(snapshot) {
      const state = current();
      let entries = state.snapshots.get(snapshot.policyId.value);
      if (entries === undefined) {
        entries = new Map();
        state.snapshots.set(snapshot.policyId.value, entries);
      }
      const key = snapshotKey(snapshot.policyVersion, snapshot.tracking);
      const existing = entries.get(key);
      if (existing !== undefined) {
        if (!existing.equals(snapshot)) {
          throw PolicyApplicationError.policySnapshotConflict(
            snapshot.policyId.value,
            snapshot.policyVersion,
            snapshot.tracking,
          );
        }
        return existing;
      }
      entries.set(key, snapshot);
      return snapshot;
    },
    async findByVersion(policyId, policyVersion, tracking) {
      return (
        current().snapshots.get(policyId.value)?.get(snapshotKey(policyVersion, tracking)) ?? null
      );
    },
  };
}

function snapshotKey(policyVersion: number, tracking: string): string {
  return `${policyVersion}:${tracking}`;
}

function createAssignmentRepository(current: () => MemoryState): AssignmentRepository {
  return {
    async insert(assignment) {
      const state = current();
      if (!state.policies.has(assignment.policyId.value)) {
        throw PolicyApplicationError.policyNotFound(assignment.policyId.value);
      }

      const existing = [...state.assignments.values()].find((candidate) =>
        candidate.hasLogicalKey(
          assignment.policyId,
          assignment.sellableId,
          assignment.counterpartyId,
        ),
      );
      if (existing !== undefined) {
        return { status: "existing", assignment: existing };
      }
      if (state.assignments.has(assignment.id.value)) {
        throw AssignmentApplicationError.assignmentIdAlreadyExists(assignment.id.value);
      }
      state.assignments.set(assignment.id.value, assignment);
      const created: AssignmentInsertResult = { status: "created", assignment };
      return created;
    },
    async update(assignment) {
      const state = current();
      if (!state.assignments.has(assignment.id.value)) {
        throw AssignmentApplicationError.assignmentNotFound(assignment.id.value);
      }
      state.assignments.set(assignment.id.value, assignment);
    },
    async findById(id) {
      return current().assignments.get(id.value) ?? null;
    },
    async findBySellable(sellableId) {
      return [...current().assignments.values()]
        .filter((assignment) => assignment.sellableId.equals(sellableId))
        .toSorted((left, right) => compareText(left.id.value, right.id.value));
    },
  };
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
