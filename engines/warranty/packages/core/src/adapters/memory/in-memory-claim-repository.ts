import { ClaimError } from "../../domain/index.js";
import type { WarrantyClaim } from "../../domain/index.js";
import { ClaimApplicationError } from "../../application/claims/errors.js";
import type {
  ClaimEvidenceHistoryEntry,
  ClaimListCriteria,
  ClaimRepository,
} from "../../application/claims/ports.js";
import { claimEvidenceHistoryKey, claimIdFromEvidenceHistoryKey } from "./memory-state.js";
import type { MemoryState } from "./memory-state.js";

export function createMemoryClaimRepository(current: () => MemoryState): ClaimRepository {
  return {
    async insert(claim) {
      const state = current();
      if (state.claims.has(claim.id.value)) {
        throw ClaimApplicationError.claimAlreadyExists(claim.id.value);
      }
      if (claim.relatedClaimId !== undefined && !state.claims.has(claim.relatedClaimId.value)) {
        throw ClaimApplicationError.claimNotFound(claim.relatedClaimId.value);
      }
      state.claims.set(claim.id.value, claim);
      for (const evidence of claim.evidence) {
        state.claimEvidenceHistory.set(
          claimEvidenceHistoryKey(claim.id.value, evidence.documentId),
          { evidence },
        );
      }
    },
    async findById(id) {
      return current().claims.get(id.value) ?? null;
    },
    async update(claim, expectedVersion, mutation) {
      const state = current();
      const stored = state.claims.get(claim.id.value);
      if (stored === undefined) {
        throw ClaimApplicationError.claimNotFound(claim.id.value);
      }
      if (stored.version !== expectedVersion) {
        throw ClaimApplicationError.claimVersionConflict(
          claim.id.value,
          expectedVersion,
          stored.version,
        );
      }
      if (mutation.kind === "evidenceAdded") {
        const key = claimEvidenceHistoryKey(claim.id.value, mutation.evidence.documentId);
        if (state.claimEvidenceHistory.has(key)) {
          throw ClaimError.duplicateEvidence(mutation.evidence.documentId);
        }
        state.claimEvidenceHistory.set(key, { evidence: mutation.evidence });
      } else if (mutation.kind === "evidenceRemoved") {
        const key = claimEvidenceHistoryKey(claim.id.value, mutation.documentId);
        const entry = state.claimEvidenceHistory.get(key);
        if (entry === undefined || entry.removedAt !== undefined) {
          throw ClaimError.evidenceNotFound(mutation.documentId);
        }
        state.claimEvidenceHistory.set(key, {
          evidence: entry.evidence,
          removedAt: new Date(mutation.removedAt.getTime()),
          removedActorId: mutation.actorId,
          removalReason: mutation.reason,
        });
      }
      state.claims.set(claim.id.value, claim);
      return claim;
    },
    async list(criteria: ClaimListCriteria = {}) {
      const filtered = [...current().claims.values()]
        .filter((claim) => matchesCriteria(claim, criteria))
        .toSorted(compareClaims);
      const offset = criteria.offset ?? 0;
      const start = filtered.slice(offset);
      return criteria.limit === undefined ? start : start.slice(0, criteria.limit);
    },
    async readHistory(claimId) {
      const state = current();
      const claim = state.claims.get(claimId.value);
      if (claim === undefined) return null;
      const entries: ClaimEvidenceHistoryEntry[] = [];
      for (const [key, entry] of state.claimEvidenceHistory) {
        if (claimIdFromEvidenceHistoryKey(key) !== claimId.value) continue;
        entries.push(copyEntry(entry));
      }
      return {
        claim,
        evidenceHistory: entries.toSorted(compareEvidenceHistory),
      };
    },
  };
}

function matchesCriteria(claim: WarrantyClaim, criteria: ClaimListCriteria): boolean {
  if (criteria.grantId !== undefined && !claim.grantId.equals(criteria.grantId)) return false;
  if (criteria.status !== undefined && claim.status !== criteria.status) return false;
  if (
    criteria.counterpartyId !== undefined &&
    !claim.counterpartyId.equals(criteria.counterpartyId)
  ) {
    return false;
  }
  if (criteria.relatedClaimId !== undefined) {
    if (
      claim.relatedClaimId === undefined ||
      !claim.relatedClaimId.equals(criteria.relatedClaimId)
    ) {
      return false;
    }
  }
  if (
    criteria.openedAtFrom !== undefined &&
    claim.openedAt.getTime() < criteria.openedAtFrom.getTime()
  ) {
    return false;
  }
  if (
    criteria.openedAtTo !== undefined &&
    claim.openedAt.getTime() > criteria.openedAtTo.getTime()
  ) {
    return false;
  }
  return true;
}

function compareClaims(left: WarrantyClaim, right: WarrantyClaim): number {
  const leftOpened = left.openedAt.getTime();
  const rightOpened = right.openedAt.getTime();
  if (leftOpened !== rightOpened) return leftOpened - rightOpened;
  if (left.id.value < right.id.value) return -1;
  if (left.id.value > right.id.value) return 1;
  return 0;
}

function compareEvidenceHistory(
  left: ClaimEvidenceHistoryEntry,
  right: ClaimEvidenceHistoryEntry,
): number {
  const difference = left.evidence.addedAt.getTime() - right.evidence.addedAt.getTime();
  if (difference !== 0) return difference;
  if (left.evidence.documentId < right.evidence.documentId) return -1;
  if (left.evidence.documentId > right.evidence.documentId) return 1;
  return 0;
}

function copyEntry(entry: ClaimEvidenceHistoryEntry): ClaimEvidenceHistoryEntry {
  return {
    evidence: entry.evidence,
    ...(entry.removedAt !== undefined ? { removedAt: new Date(entry.removedAt.getTime()) } : {}),
    ...(entry.removedActorId !== undefined ? { removedActorId: entry.removedActorId } : {}),
    ...(entry.removalReason !== undefined ? { removalReason: entry.removalReason } : {}),
  };
}
