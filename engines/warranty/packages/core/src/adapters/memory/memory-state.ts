import type {
  EvidenceReference,
  WarrantyGrant,
  WarrantyPolicy,
  WarrantyPolicyAssignment,
  WarrantyPolicySnapshot,
} from "../../domain/index.js";

export interface GrantEvidenceHistoryEntry {
  readonly evidence: EvidenceReference;
  readonly removedAt?: Date;
  readonly removedActorId?: string;
  readonly removalReason?: string;
}

export interface MemoryIdempotencyRecord {
  readonly scope: string;
  readonly operation: string;
  readonly key: string;
  readonly requestFingerprint: string;
  readonly status: "in_progress" | "completed";
  readonly operationId: string;
  readonly claimId: string;
  readonly resultRef: string | null;
  readonly result: unknown;
}

export interface MemoryState {
  readonly policies: Map<string, WarrantyPolicy>;
  readonly assignments: Map<string, WarrantyPolicyAssignment>;
  readonly snapshots: Map<string, Map<string, WarrantyPolicySnapshot>>;
  readonly grants: Map<string, WarrantyGrant>;
  readonly grantFingerprints: Map<string, string>;
  readonly grantEvidenceHistory: Map<string, GrantEvidenceHistoryEntry>;
  readonly idempotency: Map<string, MemoryIdempotencyRecord>;
}

export function emptyState(): MemoryState {
  return {
    policies: new Map(),
    assignments: new Map(),
    snapshots: new Map(),
    grants: new Map(),
    grantFingerprints: new Map(),
    grantEvidenceHistory: new Map(),
    idempotency: new Map(),
  };
}

export function cloneState(state: MemoryState): MemoryState {
  const snapshots = new Map<string, Map<string, WarrantyPolicySnapshot>>();
  for (const [policyId, entries] of state.snapshots) {
    snapshots.set(policyId, new Map(entries));
  }
  return {
    policies: new Map(state.policies),
    assignments: new Map(state.assignments),
    snapshots,
    grants: new Map(state.grants),
    grantFingerprints: new Map(state.grantFingerprints),
    grantEvidenceHistory: new Map(state.grantEvidenceHistory),
    idempotency: new Map(state.idempotency),
  };
}

export function evidenceHistoryKey(grantId: string, documentId: string): string {
  return JSON.stringify([grantId, documentId]);
}

export function idempotencyRecordKey(scope: string, operation: string, key: string): string {
  return JSON.stringify([scope, operation, key]);
}
