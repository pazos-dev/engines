import { GrantError } from "../../domain/index.js";
import type { GrantSourceFact, WarrantyGrant, EvidenceReference } from "../../domain/index.js";
import { GrantApplicationError } from "../../application/grants/errors.js";
import type {
  GrantEvidenceRemoval,
  GrantInsertResult,
  GrantListCriteria,
  WarrantyGrantRepository,
} from "../../application/grants/ports.js";
import { evidenceHistoryKey } from "./memory-state.js";
import type { MemoryState } from "./memory-state.js";

export function createMemoryGrantRepository(current: () => MemoryState): WarrantyGrantRepository {
  return {
    async insert(grant, registrationFingerprint): Promise<GrantInsertResult> {
      const state = current();
      const existingById = state.grants.get(grant.id.value);
      if (existingById !== undefined) {
        if (
          grant.sourceFact !== undefined &&
          existingById.sourceFact !== undefined &&
          grant.sourceFact.equals(existingById.sourceFact)
        ) {
          return {
            status: "existing",
            grant: existingById,
            registrationFingerprint: state.grantFingerprints.get(existingById.id.value) ?? null,
          };
        }
        throw GrantApplicationError.grantIdAlreadyExists(grant.id.value);
      }
      if (grant.sourceFact !== undefined) {
        const existing = findBySourceFactInState(state, grant.sourceFact);
        if (existing !== null) {
          return {
            status: "existing",
            grant: existing,
            registrationFingerprint: state.grantFingerprints.get(existing.id.value) ?? null,
          };
        }
      }
      state.grants.set(grant.id.value, grant);
      state.grantFingerprints.set(grant.id.value, registrationFingerprint);
      for (const evidence of grant.evidence) {
        state.grantEvidenceHistory.set(evidenceHistoryKey(grant.id.value, evidence.documentId), {
          evidence,
        });
      }
      return { status: "created", grant, registrationFingerprint };
    },
    async findById(id) {
      return current().grants.get(id.value) ?? null;
    },
    async findBySourceFact(sourceFact) {
      return findBySourceFactInState(current(), sourceFact);
    },
    async list(criteria: GrantListCriteria = {}) {
      return [...current().grants.values()]
        .filter((grant) => matchesCriteria(grant, criteria))
        .toSorted((left, right) => compareText(left.id.value, right.id.value));
    },
    async addEvidence(grantId, evidence) {
      const state = current();
      const grant = state.grants.get(grantId.value);
      if (grant === undefined) {
        throw GrantApplicationError.grantNotFound(grantId.value);
      }
      const historyKey = evidenceHistoryKey(grantId.value, evidence.documentId);
      if (state.grantEvidenceHistory.has(historyKey)) {
        throw GrantError.duplicateEvidence(evidence.documentId);
      }
      const updated = grant.addEvidence(evidence);
      state.grants.set(grantId.value, updated);
      state.grantEvidenceHistory.set(historyKey, { evidence });
      return updated;
    },
    async removeEvidence(grantId, removal) {
      const state = current();
      const grant = state.grants.get(grantId.value);
      if (grant === undefined) {
        throw GrantApplicationError.grantNotFound(grantId.value);
      }
      const updated = grant.removeEvidence(removal.documentId);
      const historyKey = evidenceHistoryKey(grantId.value, removal.documentId);
      const entry = state.grantEvidenceHistory.get(historyKey);
      if (entry !== undefined) {
        state.grantEvidenceHistory.set(historyKey, removedEntry(entry, removal));
      }
      state.grants.set(grantId.value, updated);
      return updated;
    },
  };
}

function findBySourceFactInState(
  state: MemoryState,
  sourceFact: GrantSourceFact,
): WarrantyGrant | null {
  for (const grant of state.grants.values()) {
    if (grant.sourceFact !== undefined && grant.sourceFact.hasSameDurableIdentity(sourceFact)) {
      return grant;
    }
  }
  return null;
}

function removedEntry(
  entry: { readonly evidence: EvidenceReference },
  removal: GrantEvidenceRemoval,
): {
  readonly evidence: EvidenceReference;
  readonly removedAt: Date;
  readonly removedActorId: string;
  readonly removalReason: string;
} {
  return {
    evidence: entry.evidence,
    removedAt: new Date(removal.removedAt.getTime()),
    removedActorId: removal.actorId,
    removalReason: removal.reason,
  };
}

function matchesCriteria(grant: WarrantyGrant, criteria: GrantListCriteria): boolean {
  if (criteria.direction !== undefined && grant.direction !== criteria.direction) return false;
  if (criteria.sellableId !== undefined && !grant.subject.sellableId.equals(criteria.sellableId)) {
    return false;
  }
  if (
    criteria.counterpartyId !== undefined &&
    !grant.counterpartyId.equals(criteria.counterpartyId)
  ) {
    return false;
  }
  if (criteria.unitId !== undefined) {
    if (grant.subject.unitId === undefined || !grant.subject.unitId.equals(criteria.unitId)) {
      return false;
    }
  }
  if (criteria.origin !== undefined && grant.origin !== criteria.origin) return false;
  if (
    criteria.sourceDocumentId !== undefined &&
    grant.sourceFact?.sourceDocumentId !== criteria.sourceDocumentId
  ) {
    return false;
  }
  if (criteria.physicalReference !== undefined) {
    const wanted = criteria.physicalReference;
    if (!grant.subject.physicalReferences.some((reference) => reference.equals(wanted))) {
      return false;
    }
  }
  return true;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
