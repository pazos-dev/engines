import {
  ClaimError,
  CoverageTransferError,
  ExecutionError,
  ResolutionError,
} from "../../domain/index.js";
import type {
  ClaimResolution,
  CoverageReservation,
  CoverageTransfer,
  WarrantyClaim,
  WarrantyExecution,
} from "../../domain/index.js";
import { ClaimApplicationError } from "../../application/claims/errors.js";
import type {
  ClaimEvidenceHistoryEntry,
  ClaimListCriteria,
  ClaimRepository,
} from "../../application/claims/ports.js";
import {
  claimEvidenceHistoryKey,
  claimIdFromEvidenceHistoryKey,
  coverageReservationKey,
} from "./memory-state.js";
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
    async findByIdWithResolution(id) {
      const state = current();
      const claim = state.claims.get(id.value);
      if (claim === undefined) return null;
      return { claim, currentResolution: currentResolutionFor(state, id.value) };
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
      return listClaims(current(), criteria);
    },
    async listWithResolution(criteria: ClaimListCriteria = {}) {
      const state = current();
      return listClaims(state, criteria).map((claim) => ({
        claim,
        currentResolution: currentResolutionFor(state, claim.id.value),
      }));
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
    async insertResolutionRevision(revision) {
      const state = current();
      if (!state.claims.has(revision.claimId.value)) {
        throw ClaimApplicationError.claimNotFound(revision.claimId.value);
      }
      const existing = state.claimResolutionRevisions.get(revision.claimId.value) ?? [];
      if (existing.some((item) => item.revision === revision.revision)) {
        throw ResolutionError.duplicateRevision(revision.claimId.value, revision.revision);
      }
      state.claimResolutionRevisions.set(
        revision.claimId.value,
        [...existing, revision].toSorted((left, right) => left.revision - right.revision),
      );
    },
    async updateCurrentResolution(claimId, revision) {
      const state = current();
      const revisions = state.claimResolutionRevisions.get(claimId.value) ?? [];
      if (!revisions.some((item) => item.revision === revision)) {
        throw ResolutionError.invalidRevision(
          `claim ${claimId.value} has no resolution revision ${revision}`,
        );
      }
      const currentRevision = state.claimResolutionCurrent.get(claimId.value);
      if (currentRevision !== undefined && revision <= currentRevision) {
        throw ResolutionError.invalidRevision(
          `claim ${claimId.value} resolution pointer must advance beyond ${currentRevision}`,
        );
      }
      state.claimResolutionCurrent.set(claimId.value, revision);
    },
    async currentResolutionRevision(claimId) {
      return current().claimResolutionCurrent.get(claimId.value) ?? null;
    },
    async findCurrentResolution(claimId) {
      return currentResolutionFor(current(), claimId.value);
    },
    async listResolutionRevisions(claimId) {
      return [...(current().claimResolutionRevisions.get(claimId.value) ?? [])];
    },
    async finalizeReservation(claimId, revision, lineId, outcome, release) {
      const state = current();
      const key = coverageReservationKey(claimId.value, revision, lineId);
      const reservation = state.grantCoverageReservations.get(key);
      if (reservation === undefined) return null;
      const next =
        outcome === "consumed"
          ? reservation.consume(release.actorId, release.reason, release.at)
          : reservation.release(release.actorId, release.reason, release.at);
      state.grantCoverageReservations.set(key, next);
      return next;
    },
    async releaseActiveReservations(claimId, release) {
      const state = current();
      const entries = [...state.grantCoverageReservations.entries()]
        .filter(
          ([, reservation]) =>
            reservation.claimId.equals(claimId) && reservation.status === "active",
        )
        .toSorted((left, right) => compareReservations(left[1], right[1]));
      const planned = entries.map(([key, reservation]) => ({
        key,
        next: reservation.release(release.actorId, release.reason, release.at),
      }));
      for (const item of planned) {
        state.grantCoverageReservations.set(item.key, item.next);
      }
      return planned.map((item) => item.next);
    },
    async listActiveReservationsByGrant(grantId) {
      return [...current().grantCoverageReservations.values()]
        .filter((reservation) => reservation.grantId.equals(grantId))
        .filter((reservation) => reservation.status === "active")
        .toSorted(compareReservations);
    },
    async listActiveReservationsByClaim(claimId) {
      return [...current().grantCoverageReservations.values()]
        .filter((reservation) => reservation.claimId.equals(claimId))
        .filter((reservation) => reservation.status === "active")
        .toSorted(compareReservations);
    },
    async listReservationsByGrant(grantId) {
      return [...current().grantCoverageReservations.values()]
        .filter((reservation) => reservation.grantId.equals(grantId))
        .toSorted(compareReservations);
    },
    async insertReservations(reservations) {
      const state = current();
      for (const reservation of reservations) {
        const key = coverageReservationKey(
          reservation.claimId.value,
          reservation.revision,
          reservation.lineId,
        );
        if (state.grantCoverageReservations.has(key)) {
          throw ClaimApplicationError.reservationConflict(
            reservation.claimId.value,
            reservation.revision,
            reservation.lineId,
          );
        }
        state.grantCoverageReservations.set(key, reservation);
      }
    },
    async insertExecution(execution) {
      const state = current();
      if (state.claimExecutions.has(execution.id)) {
        throw ExecutionError.duplicateId(execution.id);
      }
      if (execution.kind !== "repair") {
        for (const existing of state.claimExecutions.values()) {
          if (existing.reference.equals(execution.reference)) {
            throw ExecutionError.referenceConflict(execution.reference.toJSON());
          }
        }
      }
      const claim = state.claims.get(execution.claimId.value);
      if (claim === undefined) {
        throw ClaimApplicationError.claimNotFound(execution.claimId.value);
      }
      const revisions = state.claimResolutionRevisions.get(execution.claimId.value) ?? [];
      const revision = revisions.find((item) => item.revision === execution.revision);
      if (revision === undefined) {
        throw ResolutionError.invalidRevision(
          `claim ${execution.claimId.value} has no resolution revision ${execution.revision}`,
        );
      }
      if (!revision.lines.some((line) => line.lineId === execution.lineId)) {
        throw ResolutionError.invalidLine(
          `execution line ${execution.lineId} was not found in the claim resolution revision`,
        );
      }
      state.claimExecutions.set(execution.id, execution);
    },
    async findExecutionById(id) {
      return current().claimExecutions.get(id) ?? null;
    },
    async listExecutionsByClaim(claimId) {
      return [...current().claimExecutions.values()]
        .filter((execution) => execution.claimId.equals(claimId))
        .toSorted(compareExecutions);
    },
    async listExecutionsByGrant(grantId) {
      return [...current().claimExecutions.values()]
        .filter((execution) => execution.grantId.equals(grantId))
        .toSorted(compareExecutions);
    },
    async insertCoverageTransfer(transfer) {
      const state = current();
      const existingById = state.claimCoverageTransfers.get(transfer.id);
      if (existingById !== undefined) {
        throw CoverageTransferError.duplicateTransfer(transfer.id);
      }
      for (const existing of state.claimCoverageTransfers.values()) {
        if (existing.successorGrantId.equals(transfer.successorGrantId)) {
          throw CoverageTransferError.successorConflict(transfer.successorGrantId.value);
        }
        if (existing.executionId === transfer.executionId) {
          throw CoverageTransferError.executionConflict(transfer.executionId);
        }
        if (existing.reference.equals(transfer.reference)) {
          throw CoverageTransferError.referenceConflict(transfer.reference.toJSON());
        }
      }
      if (!state.grants.has(transfer.sourceGrantId.value)) {
        throw ClaimApplicationError.grantNotFound(transfer.sourceGrantId.value);
      }
      if (!state.grants.has(transfer.successorGrantId.value)) {
        throw ClaimApplicationError.grantNotFound(transfer.successorGrantId.value);
      }
      if (!state.claims.has(transfer.claimId.value)) {
        throw ClaimApplicationError.claimNotFound(transfer.claimId.value);
      }
      if (!state.claimExecutions.has(transfer.executionId)) {
        throw ClaimApplicationError.coverageTransferExecutionNotFound(transfer.executionId);
      }
      state.claimCoverageTransfers.set(transfer.id, transfer);
    },
    async findCoverageTransferById(id) {
      return current().claimCoverageTransfers.get(id) ?? null;
    },
    async listCoverageTransfersBySourceGrant(grantId) {
      return [...current().claimCoverageTransfers.values()]
        .filter((transfer) => transfer.sourceGrantId.equals(grantId))
        .toSorted(compareTransfers);
    },
    async listCoverageTransfersByClaim(claimId) {
      return [...current().claimCoverageTransfers.values()]
        .filter((transfer) => transfer.claimId.equals(claimId))
        .toSorted(compareTransfers);
    },
  };
}

function listClaims(state: MemoryState, criteria: ClaimListCriteria): readonly WarrantyClaim[] {
  const filtered = [...state.claims.values()]
    .filter((claim) => matchesCriteria(claim, criteria))
    .toSorted(compareClaims);
  const offset = criteria.offset ?? 0;
  const start = filtered.slice(offset);
  return criteria.limit === undefined ? start : start.slice(0, criteria.limit);
}

function currentResolutionFor(state: MemoryState, claimId: string): ClaimResolution | null {
  const revision = state.claimResolutionCurrent.get(claimId);
  if (revision === undefined) return null;
  const revisions = state.claimResolutionRevisions.get(claimId) ?? [];
  return revisions.find((item) => item.revision === revision) ?? null;
}

function compareExecutions(left: WarrantyExecution, right: WarrantyExecution): number {
  const difference = left.recordedAt.getTime() - right.recordedAt.getTime();
  if (difference !== 0) return difference;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function compareTransfers(left: CoverageTransfer, right: CoverageTransfer): number {
  const difference = left.occurredAt.getTime() - right.occurredAt.getTime();
  if (difference !== 0) return difference;
  const recorded = left.recordedAt.getTime() - right.recordedAt.getTime();
  if (recorded !== 0) return recorded;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function compareReservations(left: CoverageReservation, right: CoverageReservation): number {
  if (left.claimId.value < right.claimId.value) return -1;
  if (left.claimId.value > right.claimId.value) return 1;
  if (left.revision !== right.revision) return left.revision - right.revision;
  if (left.lineId < right.lineId) return -1;
  if (left.lineId > right.lineId) return 1;
  return 0;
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
