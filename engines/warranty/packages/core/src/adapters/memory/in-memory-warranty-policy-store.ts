import { AsyncLocalStorage } from "node:async_hooks";
import { CompanyScope, PolicyError } from "../../domain/index.js";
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
import type { ClaimRepository } from "../../application/claims/ports.js";
import type {
  GrantLifecycleRepository,
  WarrantyGrantRepository,
  WarrantyGrantStore,
} from "../../application/grants/ports.js";
import type {
  WarrantyFactStore,
  WarrantyInboxMessageStore,
} from "../../application/inbox/index.js";
import type { IdempotencyStore, OutboxStore } from "../../application/shared/index.js";
import type { WarrantyReadModel } from "../../application/read-models/index.js";
import { cloneState, emptyState } from "./memory-state.js";
import type { MemoryState } from "./memory-state.js";
import { createMemoryClaimRepository } from "./in-memory-claim-repository.js";
import { createMemoryGrantLifecycleRepository } from "./in-memory-grant-lifecycle-repository.js";
import { createMemoryGrantRepository } from "./in-memory-grant-repository.js";
import { createMemoryIdempotencyStore } from "./in-memory-idempotency-store.js";
import { createMemoryInboxMessageStore } from "./in-memory-inbox-message-store.js";
import { createMemoryOutboxStore } from "./in-memory-outbox-store.js";
import { createMemoryReadModel } from "./in-memory-read-model.js";

/**
 * Adaptador funcional en memoria del ambito de una empresa.
 * Cada instancia queda fijada al CompanyScope recibido: serializa operaciones, trabaja sobre una
 * copia transaccional y revierte el estado ante cualquier error. Su `scope` no se puede cambiar.
 */
export class InMemoryWarrantyPolicyStore
  implements WarrantyPolicyStore, WarrantyGrantStore, WarrantyFactStore
{
  readonly policies: WarrantyPolicyRepository;
  readonly assignments: AssignmentRepository;
  readonly snapshots: WarrantyPolicySnapshotRepository;
  readonly grants: WarrantyGrantRepository;
  readonly claims: ClaimRepository;
  readonly lifecycle: GrantLifecycleRepository;
  readonly idempotency: IdempotencyStore;
  readonly inbox: WarrantyInboxMessageStore;
  readonly outbox: OutboxStore;
  readonly readModels: WarrantyReadModel;
  readonly #scope: CompanyScope;
  readonly #open = new AsyncLocalStorage<{ closed: boolean; mode: "write" | "read" }>();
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
    this.grants = createMemoryGrantRepository(current);
    this.claims = createMemoryClaimRepository(current);
    this.lifecycle = createMemoryGrantLifecycleRepository(current);
    this.idempotency = createMemoryIdempotencyStore(current);
    this.inbox = createMemoryInboxMessageStore(current);
    this.outbox = createMemoryOutboxStore(current, this.#scope.companyId);
    const readModels = createMemoryReadModel(current, this.#scope.companyId);
    this.readModels = {
      listPolicies: (filter) => this.withReadSnapshot(() => readModels.listPolicies(filter)),
      getApplicablePolicies: (input) =>
        this.withReadSnapshot(() => readModels.getApplicablePolicies(input)),
      listGrants: (filter) => this.withReadSnapshot(() => readModels.listGrants(filter)),
      listCoverage: (filter) => this.withReadSnapshot(() => readModels.listCoverage(filter)),
      listExpiringGrants: (input) =>
        this.withReadSnapshot(() => readModels.listExpiringGrants(input)),
      listClaims: (filter) => this.withReadSnapshot(() => readModels.listClaims(filter)),
    };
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
    const open = this.#open.getStore();
    if (open !== undefined) {
      if (open.closed) {
        throw PolicyApplicationError.invalidCommand("unit of work transaction is closed");
      }
      if (open.mode === "read") {
        throw PolicyApplicationError.invalidCommand(
          "unit of work cannot start inside a read snapshot",
        );
      }
      return work();
    }

    const result = this.#queue.then(async () => {
      const draft = cloneState(this.#state);
      const transaction = { closed: false, mode: "write" as const };
      this.#activeState = draft;
      try {
        return await this.#open.run(transaction, async () => {
          const value = await work();
          this.#state = draft;
          return value;
        });
      } finally {
        transaction.closed = true;
        this.#activeState = undefined;
      }
    });
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async withReadSnapshot<T>(work: () => Promise<T>): Promise<T> {
    if (typeof work !== "function") {
      throw PolicyApplicationError.invalidCommand("read snapshot requires a function");
    }
    const open = this.#open.getStore();
    if (open !== undefined) {
      if (open.closed) {
        throw PolicyApplicationError.invalidCommand("unit of work transaction is closed");
      }
      return work();
    }

    const result = this.#queue.then(async () => {
      const transaction = { closed: false, mode: "read" as const };
      try {
        return await this.#open.run(transaction, work);
      } finally {
        transaction.closed = true;
      }
    });
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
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
      const policyId = snapshot.policyId;
      const policyVersion = snapshot.policyVersion;
      if (policyId === undefined || policyVersion === undefined) {
        throw PolicyError.invalidSnapshot("policy snapshot store requires a policy snapshot");
      }
      const state = current();
      let entries = state.snapshots.get(policyId.value);
      if (entries === undefined) {
        entries = new Map();
        state.snapshots.set(policyId.value, entries);
      }
      const key = snapshotKey(policyVersion, snapshot.tracking);
      const existing = entries.get(key);
      if (existing !== undefined) {
        if (!existing.equals(snapshot)) {
          throw PolicyApplicationError.policySnapshotConflict(
            policyId.value,
            policyVersion,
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
