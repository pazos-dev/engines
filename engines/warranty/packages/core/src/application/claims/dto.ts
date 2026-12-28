import type {
  ClaimStatus,
  EvidenceKind,
  ReplacementPolicy,
  ResolutionEffect,
  ResolutionLineKind,
} from "../../domain/index.js";
import type { CoverageBalanceDto, GrantDto, GrantSourceFactInput } from "../grants/index.js";

export interface ClaimEvidenceInput {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string | null;
  readonly addedAt?: string | null;
  readonly actorId?: string | null;
}

export interface ClaimExternalAuthorizationInput {
  readonly reference: string;
  readonly reason: string;
  readonly evidenceDocumentId: string;
}

export interface ClaimEvidenceDto {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string;
  readonly addedAt: string;
  readonly actorId: string;
}

export interface ClaimExternalAuthorizationDto {
  readonly reference: string;
  readonly reason: string;
  readonly evidenceDocumentId: string;
}

export interface ClaimTransitionDto {
  readonly previousStatus: ClaimStatus;
  readonly newStatus: ClaimStatus;
  readonly at: string;
  readonly actorId: string;
  readonly reason?: string;
  readonly externalAuthorization?: ClaimExternalAuthorizationDto;
}

export interface ClaimDto {
  readonly id: string;
  readonly grantId: string;
  readonly counterpartyId: string;
  readonly quantity: string;
  readonly description: string;
  readonly evidence: readonly ClaimEvidenceDto[];
  readonly status: ClaimStatus;
  readonly actorId: string;
  readonly openedAt: string;
  readonly closedAt?: string;
  readonly version: number;
  readonly history: readonly ClaimTransitionDto[];
  readonly relatedClaimId?: string;
  readonly externalAuthorization?: ClaimExternalAuthorizationDto;
  readonly currentResolutionRevision?: number;
}

export interface ResolutionLineInput {
  readonly lineId?: string | null;
  readonly kind: ResolutionLineKind;
  readonly quantity: string;
  readonly effect?: ResolutionEffect | null;
  readonly description?: string | null;
  readonly notes?: string | null;
}

export interface ReviseResolutionInput {
  readonly claimId: string;
  readonly expectedVersion: number;
  readonly actorId: string;
  readonly reason: string;
  readonly lines: readonly ResolutionLineInput[];
  readonly idempotencyKey: string;
  readonly recordedAt?: string | null;
  readonly at?: string | null;
}

export interface ResolutionLineDto {
  readonly lineId: string;
  readonly kind: ResolutionLineKind;
  readonly quantity: string;
  readonly effect: ResolutionEffect;
  readonly description?: string;
  readonly notes?: string;
}

export interface ClaimResolutionDto {
  readonly claimId: string;
  readonly revision: number;
  readonly lines: readonly ResolutionLineDto[];
  readonly effectiveQuantity: string;
  readonly reservedQuantity: string;
  readonly allRejected: boolean;
  readonly actorId: string;
  readonly reason: string;
  readonly recordedAt: string;
}

export interface ClaimHistoryTransitionEntryDto extends ClaimTransitionDto {
  readonly kind: "transition";
}

export interface ClaimHistoryEvidenceAddedEntryDto {
  readonly kind: "evidence-added";
  readonly documentId: string;
  readonly evidence: ClaimEvidenceDto;
  readonly at: string;
  readonly actorId: string;
}

export interface ClaimHistoryEvidenceRemovedEntryDto {
  readonly kind: "evidence-removed";
  readonly documentId: string;
  readonly at: string;
  readonly actorId: string;
  readonly reason: string;
}

export type ClaimHistoryEntryDto =
  | ClaimHistoryTransitionEntryDto
  | ClaimHistoryEvidenceAddedEntryDto
  | ClaimHistoryEvidenceRemovedEntryDto;

export interface ClaimHistoryDto {
  readonly claimId: string;
  readonly entries: readonly ClaimHistoryEntryDto[];
}

export interface ClaimCancellationGuardInput {
  readonly nothingIrreversible: boolean;
  readonly pendingReleased: boolean;
}

export interface OpenClaimInput {
  readonly id?: string;
  readonly grantId: string;
  readonly counterpartyId: string;
  readonly quantity: string;
  readonly description: string;
  readonly evidence?: readonly ClaimEvidenceInput[];
  readonly actorId: string;
  readonly openedAt?: string;
  readonly externalAuthorization?: ClaimExternalAuthorizationInput | null;
  readonly relatedClaimId?: string | null;
  readonly idempotencyKey: string;
}

export interface ClaimTransitionCommandInput {
  readonly claimId: string;
  readonly expectedVersion: number;
  readonly actorId: string;
  readonly reason?: string | null;
  readonly at?: string;
  readonly externalAuthorization?: ClaimExternalAuthorizationInput | null;
  readonly idempotencyKey: string;
}

export interface CancelClaimInput extends ClaimTransitionCommandInput {
  readonly cancellationGuard?: ClaimCancellationGuardInput | null;
}

export type StartExecutionInput = ClaimTransitionCommandInput;

export interface ExecutionReferenceInput {
  readonly source: string;
  readonly resourceType: string;
  readonly resourceId: string;
}

export interface ExecutionReferenceDto {
  readonly source: string;
  readonly resourceType: string;
  readonly resourceId: string;
}

export interface ConfirmExecutionInput {
  readonly claimId: string;
  readonly expectedVersion: number;
  readonly lineId: string;
  readonly quantity: string;
  readonly occurredAt?: string | null;
  readonly executionDate?: string | null;
  readonly recordedAt?: string | null;
  readonly at?: string | null;
  readonly reference: ExecutionReferenceInput;
  readonly actorId: string;
  readonly process?: string | null;
  readonly reason?: string | null;
  readonly executionId?: string | null;
  readonly idempotencyKey: string;
}

export interface ClaimExecutionDto {
  readonly id: string;
  readonly grantId: string;
  readonly claimId: string;
  readonly revision: number;
  readonly lineId: string;
  readonly kind: ResolutionLineKind;
  readonly effect: ResolutionEffect;
  readonly quantity: string;
  readonly reference: ExecutionReferenceDto;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly actorId?: string;
  readonly process?: string;
}

export interface SuccessorSubjectInput {
  readonly kind: "quantity" | "unit";
  readonly sellableId: string;
  readonly quantity?: string | null;
  readonly unitId?: string | null;
  readonly physicalReferences?:
    | readonly {
        readonly type: string;
        readonly value: string;
      }[]
    | null;
}

export interface ReplacementContinuityInput {
  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  readonly actorId?: string | null;
  readonly reason?: string | null;
  readonly term?: { readonly length: number; readonly unit: string } | null;
}

export interface ConfirmReplacementInput {
  readonly claimId: string;
  readonly expectedVersion: number;
  readonly lineId: string;
  readonly quantity: string;
  readonly occurredAt?: string | null;
  readonly executionDate?: string | null;
  readonly recordedAt?: string | null;
  readonly at?: string | null;
  readonly reference: ExecutionReferenceInput;
  readonly successorSubject: SuccessorSubjectInput;
  readonly successorGrantId?: string | null;
  readonly executionId?: string | null;
  readonly transferId?: string | null;
  readonly commercialFact?: GrantSourceFactInput | null;
  readonly continuity?: ReplacementContinuityInput | null;
  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  readonly term?: { readonly length: number; readonly unit: string } | null;
  readonly actorId: string;
  readonly process?: string | null;
  readonly reason?: string | null;
  readonly idempotencyKey: string;
}

export interface CoverageTransferDto {
  readonly id: string;
  readonly sourceGrantId: string;
  readonly successorGrantId: string;
  readonly claimId: string;
  readonly resolutionRevision: number;
  readonly lineId: string;
  readonly executionId: string;
  readonly quantity: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly continuityPolicy: ReplacementPolicy;
  readonly successorStartsAt: string;
  readonly successorEndsAt: string;
  readonly actorId: string;
  readonly reason?: string;
  readonly reference: ExecutionReferenceDto;
}

export interface ReplacementResultDto {
  readonly claim: ClaimDto;
  readonly execution: ClaimExecutionDto;
  readonly successorGrant: GrantDto;
  readonly transfer: CoverageTransferDto;
  readonly sourceBalance: CoverageBalanceDto;
}

export interface AddClaimEvidenceInput {
  readonly claimId: string;
  readonly expectedVersion: number;
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string | null;
  readonly addedAt?: string | null;
  readonly actorId: string;
  readonly idempotencyKey: string;
}

export interface RemoveClaimEvidenceInput {
  readonly claimId: string;
  readonly expectedVersion: number;
  readonly documentId: string;
  readonly actorId: string;
  readonly reason: string;
  readonly removedAt?: string;
  readonly idempotencyKey: string;
}

export interface ListClaimsFilter {
  readonly grantId?: string;
  readonly status?: ClaimStatus;
  readonly counterpartyId?: string;
  readonly openedAtFrom?: string;
  readonly openedAtTo?: string;
  readonly relatedClaimId?: string;
  readonly limit?: number;
  readonly offset?: number;
}
