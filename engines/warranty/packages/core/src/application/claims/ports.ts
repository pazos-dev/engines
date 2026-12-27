import type {
  ClaimId,
  ClaimStatus,
  ClaimTransition,
  CounterpartyId,
  EvidenceReference,
  GrantId,
  WarrantyClaim,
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
    };

/**
 * Puerto de reclamos de la empresa del ambito.
 * `update` es condicional por version y persiste atomico el estado, la transicion y la evidencia
 * en la misma unidad de trabajo; una version obsoleta falla con ClaimVersionConflictError.
 */
export interface ClaimRepository {
  insert(claim: WarrantyClaim): Promise<void>;
  findById(id: ClaimId): Promise<WarrantyClaim | null>;
  update(
    claim: WarrantyClaim,
    expectedVersion: number,
    mutation: ClaimMutation,
  ): Promise<WarrantyClaim>;
  list(criteria?: ClaimListCriteria): Promise<readonly WarrantyClaim[]>;
  readHistory(claimId: ClaimId): Promise<ClaimHistorySnapshot | null>;
}
