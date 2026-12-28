import type {
  ClaimId,
  ClaimResolution,
  ClaimStatus,
  ClaimTransition,
  CounterpartyId,
  CoverageReservation,
  CoverageTransfer,
  EvidenceReference,
  GrantId,
  WarrantyClaim,
  WarrantyExecution,
} from "../../domain/index.js";

/** Filtros de lectura de reclamos con orden estable por openedAt e id. */
export interface ClaimListCriteria {
  readonly grantId?: GrantId;
  readonly status?: ClaimStatus;
  readonly counterpartyId?: CounterpartyId;
  readonly openedAtFrom?: Date;
  readonly openedAtTo?: Date;
  readonly relatedClaimId?: ClaimId;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ClaimEvidenceHistoryEntry {
  readonly evidence: EvidenceReference;
  readonly removedAt?: Date;
  readonly removedActorId?: string;
  readonly removalReason?: string;
}

export interface ClaimHistorySnapshot {
  readonly claim: WarrantyClaim;
  readonly evidenceHistory: readonly ClaimEvidenceHistoryEntry[];
}

export interface ClaimSnapshot {
  readonly claim: WarrantyClaim;
  readonly currentResolution: ClaimResolution | null;
}

export type ClaimMutation =
  | {
      readonly kind: "transition";
      readonly transition: ClaimTransition;
    }
  | {
      readonly kind: "evidenceAdded";
      readonly evidence: EvidenceReference;
    }
  | {
      readonly kind: "evidenceRemoved";
      readonly documentId: string;
      readonly removedAt: Date;
      readonly actorId: string;
      readonly reason: string;
    }
  | {
      readonly kind: "resolutionRevised";
    }
  | {
      readonly kind: "executionRecorded";
    };

export interface ReservationRelease {
  readonly actorId: string;
  readonly reason: string;
  readonly at: Date;
}

export type ReservationFinalization = "released" | "consumed";

/**
 * Puerto de reclamos de la empresa del ambito.
 * `update` es condicional por version y persiste atomico el estado, la transicion y la evidencia
 * en la misma unidad de trabajo; una version obsoleta falla con ClaimVersionConflictError.
 * Las revisiones de resolucion son inmutables y las reservas de cobertura conservan su historia.
 */
export interface ClaimRepository {
  insert(claim: WarrantyClaim): Promise<void>;
  findById(id: ClaimId): Promise<WarrantyClaim | null>;
  findByIdWithResolution(id: ClaimId): Promise<ClaimSnapshot | null>;
  update(
    claim: WarrantyClaim,
    expectedVersion: number,
    mutation: ClaimMutation,
  ): Promise<WarrantyClaim>;
  list(criteria?: ClaimListCriteria): Promise<readonly WarrantyClaim[]>;
  listWithResolution(criteria?: ClaimListCriteria): Promise<readonly ClaimSnapshot[]>;
  readHistory(claimId: ClaimId): Promise<ClaimHistorySnapshot | null>;
  insertResolutionRevision(revision: ClaimResolution): Promise<void>;
  updateCurrentResolution(claimId: ClaimId, revision: number): Promise<void>;
  currentResolutionRevision(claimId: ClaimId): Promise<number | null>;
  findCurrentResolution(claimId: ClaimId): Promise<ClaimResolution | null>;
  listResolutionRevisions(claimId: ClaimId): Promise<readonly ClaimResolution[]>;
  releaseActiveReservations(
    claimId: ClaimId,
    release: ReservationRelease,
  ): Promise<readonly CoverageReservation[]>;
  finalizeReservation(
    claimId: ClaimId,
    revision: number,
    lineId: string,
    outcome: ReservationFinalization,
    release: ReservationRelease,
  ): Promise<CoverageReservation | null>;
  listActiveReservationsByGrant(grantId: GrantId): Promise<readonly CoverageReservation[]>;
  listActiveReservationsByClaim(claimId: ClaimId): Promise<readonly CoverageReservation[]>;
  listReservationsByGrant(grantId: GrantId): Promise<readonly CoverageReservation[]>;
  insertReservations(reservations: readonly CoverageReservation[]): Promise<void>;
  insertExecution(execution: WarrantyExecution): Promise<void>;
  findExecutionById(id: string): Promise<WarrantyExecution | null>;
  listExecutionsByClaim(claimId: ClaimId): Promise<readonly WarrantyExecution[]>;
  listExecutionsByGrant(grantId: GrantId): Promise<readonly WarrantyExecution[]>;
  insertCoverageTransfer(transfer: CoverageTransfer): Promise<void>;
  findCoverageTransferById(id: string): Promise<CoverageTransfer | null>;
  listCoverageTransfersBySourceGrant(grantId: GrantId): Promise<readonly CoverageTransfer[]>;
  listCoverageTransfersByClaim(claimId: ClaimId): Promise<readonly CoverageTransfer[]>;
}
