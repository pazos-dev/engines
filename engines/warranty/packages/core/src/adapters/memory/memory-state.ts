import type { GrantInvoiceSliceFact } from "../../application/grants/ports.js";
import type {
  EvidenceReference,
  GrantActivationFact,
  GrantCancellation,
  GrantDateCorrection,
  WarrantyGrant,
  WarrantyPolicy,
  WarrantyPolicyAssignment,
  WarrantyPolicySnapshot,
} from "../../domain/index.js";
import type { InboxMessageRecord } from "../../application/inbox/ports.js";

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
  readonly grantActivations: Map<string, readonly GrantActivationFact[]>;
  readonly grantDateCorrections: Map<string, readonly GrantDateCorrection[]>;
  readonly grantCancellations: Map<string, GrantCancellation>;
  readonly grantInvoiceSlices: Map<string, readonly GrantInvoiceSliceFact[]>;
  readonly idempotency: Map<string, MemoryIdempotencyRecord>;
  readonly inbox: Map<string, InboxMessageRecord>;
}

export function emptyState(): MemoryState {
  return {
    policies: new Map(),
    assignments: new Map(),
    snapshots: new Map(),
    grants: new Map(),
    grantFingerprints: new Map(),
    grantEvidenceHistory: new Map(),
    grantActivations: new Map(),
    grantDateCorrections: new Map(),
    grantCancellations: new Map(),
    grantInvoiceSlices: new Map(),
    idempotency: new Map(),
    inbox: new Map(),
  };
}

export function cloneState(state: MemoryState): MemoryState {
  const snapshots = new Map<string, Map<string, WarrantyPolicySnapshot>>();
  for (const [policyId, entries] of state.snapshots) {
    snapshots.set(policyId, new Map(entries));
  }
  const grantActivations = new Map<string, readonly GrantActivationFact[]>();
  for (const [grantId, activations] of state.grantActivations) {
    grantActivations.set(grantId, [...activations]);
  }
  const grantInvoiceSlices = new Map<string, readonly GrantInvoiceSliceFact[]>();
  for (const [grantId, slices] of state.grantInvoiceSlices) {
    grantInvoiceSlices.set(grantId, [...slices]);
  }
  const grantDateCorrections = new Map<string, readonly GrantDateCorrection[]>();
  for (const [grantId, corrections] of state.grantDateCorrections) {
    grantDateCorrections.set(grantId, [...corrections]);
  }
  return {
    policies: new Map(state.policies),
    assignments: new Map(state.assignments),
    snapshots,
    grants: new Map(state.grants),
    grantFingerprints: new Map(state.grantFingerprints),
    grantEvidenceHistory: new Map(state.grantEvidenceHistory),
    grantActivations,
    grantDateCorrections,
    grantCancellations: new Map(state.grantCancellations),
    grantInvoiceSlices,
    idempotency: new Map(state.idempotency),
    inbox: new Map(state.inbox),
  };
}

export function evidenceHistoryKey(grantId: string, documentId: string): string {
  return JSON.stringify([grantId, documentId]);
}

export function idempotencyRecordKey(scope: string, operation: string, key: string): string {
  return JSON.stringify([scope, operation, key]);
}

export function inboxMessageKey(producer: string, consumer: string, messageId: string): string {
  return JSON.stringify([producer, consumer, messageId]);
}
