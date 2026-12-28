import type { ClaimEvidenceHistoryEntry } from "../../application/claims/ports.js";
import type { GrantInvoiceSliceFact } from "../../application/grants/ports.js";
import type { OutboxPayload } from "../../application/shared/index.js";
import type {
  ClaimResolution,
  CoverageReservation,
  CoverageTransfer,
  EvidenceReference,
  GrantActivationFact,
  GrantCancellation,
  GrantDateCorrection,
  WarrantyClaim,
  WarrantyExecution,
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

export type MemoryOutboxStatus = "pending" | "processing" | "done" | "failed";

export interface MemoryOutboxMessage {
  readonly id: string;
  readonly topic: string;
  readonly aggregateId: string;
  readonly idempotencyKey: string;
  readonly payload: OutboxPayload;
  readonly status: MemoryOutboxStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MemoryOutboxDelivery {
  readonly messageId: string;
  readonly consumer: string;
  readonly status: MemoryOutboxStatus;
  readonly attempts: number;
  readonly availableAt: Date;
  readonly lockedBy: string | null;
  readonly lockedUntil: Date | null;
  readonly claimId: string | null;
  readonly lastError: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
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
  readonly claims: Map<string, WarrantyClaim>;
  readonly claimEvidenceHistory: Map<string, ClaimEvidenceHistoryEntry>;
  readonly claimResolutionRevisions: Map<string, readonly ClaimResolution[]>;
  readonly claimResolutionCurrent: Map<string, number>;
  readonly claimExecutions: Map<string, WarrantyExecution>;
  readonly claimCoverageTransfers: Map<string, CoverageTransfer>;
  readonly grantCoverageReservations: Map<string, CoverageReservation>;
  readonly grantFingerprints: Map<string, string>;
  readonly grantEvidenceHistory: Map<string, GrantEvidenceHistoryEntry>;
  readonly grantActivations: Map<string, readonly GrantActivationFact[]>;
  readonly grantDateCorrections: Map<string, readonly GrantDateCorrection[]>;
  readonly grantCancellations: Map<string, GrantCancellation>;
  readonly grantInvoiceSlices: Map<string, readonly GrantInvoiceSliceFact[]>;
  readonly idempotency: Map<string, MemoryIdempotencyRecord>;
  readonly inbox: Map<string, InboxMessageRecord>;
  readonly outboxMessages: Map<string, MemoryOutboxMessage>;
  readonly outboxDeliveries: Map<string, MemoryOutboxDelivery>;
}

export function emptyState(): MemoryState {
  return {
    policies: new Map(),
    assignments: new Map(),
    snapshots: new Map(),
    grants: new Map(),
    claims: new Map(),
    claimEvidenceHistory: new Map(),
    claimResolutionRevisions: new Map(),
    claimResolutionCurrent: new Map(),
    claimExecutions: new Map(),
    claimCoverageTransfers: new Map(),
    grantCoverageReservations: new Map(),
    grantFingerprints: new Map(),
    grantEvidenceHistory: new Map(),
    grantActivations: new Map(),
    grantDateCorrections: new Map(),
    grantCancellations: new Map(),
    grantInvoiceSlices: new Map(),
    idempotency: new Map(),
    inbox: new Map(),
    outboxMessages: new Map(),
    outboxDeliveries: new Map(),
  };
}

export function cloneState(state: MemoryState): MemoryState {
  const snapshots = new Map<string, Map<string, WarrantyPolicySnapshot>>();
  for (const [policyId, entries] of state.snapshots) {
    snapshots.set(policyId, new Map(entries));
  }
  const claimEvidenceHistory = new Map<string, ClaimEvidenceHistoryEntry>();
  for (const [key, entry] of state.claimEvidenceHistory) {
    claimEvidenceHistory.set(key, cloneClaimEvidenceHistoryEntry(entry));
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
  const outboxMessages = new Map<string, MemoryOutboxMessage>();
  for (const [id, message] of state.outboxMessages) {
    outboxMessages.set(id, cloneOutboxMessage(message));
  }
  const outboxDeliveries = new Map<string, MemoryOutboxDelivery>();
  for (const [key, delivery] of state.outboxDeliveries) {
    outboxDeliveries.set(key, cloneOutboxDelivery(delivery));
  }
  const claimResolutionRevisions = new Map<string, readonly ClaimResolution[]>();
  for (const [claimId, revisions] of state.claimResolutionRevisions) {
    claimResolutionRevisions.set(claimId, [...revisions]);
  }
  const grantCoverageReservations = new Map<string, CoverageReservation>();
  for (const [key, reservation] of state.grantCoverageReservations) {
    grantCoverageReservations.set(key, reservation);
  }
  return {
    policies: new Map(state.policies),
    assignments: new Map(state.assignments),
    snapshots,
    grants: new Map(state.grants),
    claims: new Map(state.claims),
    claimEvidenceHistory,
    claimResolutionRevisions,
    claimResolutionCurrent: new Map(state.claimResolutionCurrent),
    claimExecutions: new Map(state.claimExecutions),
    claimCoverageTransfers: new Map(state.claimCoverageTransfers),
    grantCoverageReservations,
    grantFingerprints: new Map(state.grantFingerprints),
    grantEvidenceHistory: new Map(state.grantEvidenceHistory),
    grantActivations,
    grantDateCorrections,
    grantCancellations: new Map(state.grantCancellations),
    grantInvoiceSlices,
    idempotency: new Map(state.idempotency),
    inbox: new Map(state.inbox),
    outboxMessages,
    outboxDeliveries,
  };
}

function cloneOutboxMessage(message: MemoryOutboxMessage): MemoryOutboxMessage {
  return {
    ...message,
    payload: JSON.parse(JSON.stringify(message.payload)) as OutboxPayload,
    createdAt: new Date(message.createdAt.getTime()),
    updatedAt: new Date(message.updatedAt.getTime()),
  };
}

function cloneOutboxDelivery(delivery: MemoryOutboxDelivery): MemoryOutboxDelivery {
  return {
    ...delivery,
    availableAt: new Date(delivery.availableAt.getTime()),
    lockedUntil: delivery.lockedUntil === null ? null : new Date(delivery.lockedUntil.getTime()),
    createdAt: new Date(delivery.createdAt.getTime()),
    updatedAt: new Date(delivery.updatedAt.getTime()),
  };
}

function cloneClaimEvidenceHistoryEntry(
  entry: ClaimEvidenceHistoryEntry,
): ClaimEvidenceHistoryEntry {
  return {
    evidence: entry.evidence,
    ...(entry.removedAt !== undefined ? { removedAt: new Date(entry.removedAt.getTime()) } : {}),
    ...(entry.removedActorId !== undefined ? { removedActorId: entry.removedActorId } : {}),
    ...(entry.removalReason !== undefined ? { removalReason: entry.removalReason } : {}),
  };
}

export function evidenceHistoryKey(grantId: string, documentId: string): string {
  return JSON.stringify([grantId, documentId]);
}

export function claimEvidenceHistoryKey(claimId: string, documentId: string): string {
  return JSON.stringify([claimId, documentId]);
}

export function claimIdFromEvidenceHistoryKey(key: string): string | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return null;
    return parsed[0];
  } catch {
    return null;
  }
}

export function idempotencyRecordKey(scope: string, operation: string, key: string): string {
  return JSON.stringify([scope, operation, key]);
}

export function inboxMessageKey(producer: string, consumer: string, messageId: string): string {
  return JSON.stringify([producer, consumer, messageId]);
}

export function outboxDeliveryKey(messageId: string, consumer: string): string {
  return JSON.stringify([messageId, consumer]);
}

export function coverageReservationKey(claimId: string, revision: number, lineId: string): string {
  return JSON.stringify([claimId, revision, lineId]);
}
