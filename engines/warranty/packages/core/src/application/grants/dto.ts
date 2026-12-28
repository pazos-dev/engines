import type {
  Direction,
  EvidenceKind,
  GrantOrigin,
  GrantStatus,
  HistoricalGrantState,
  PolicyStartsOn,
  ReplacementPolicy,
  TrackingMode,
} from "../../domain/index.js";
import type { PolicyCoverageDto, PolicyCoverageInput, PolicyTermDto } from "../policies/index.js";

export interface GrantSubjectDto {
  readonly kind: "quantity" | "unit";
  readonly sellableId: string;
  readonly quantity: string;
  readonly unitId?: string;
  readonly physicalReferences: readonly { readonly type: string; readonly value: string }[];
}

export interface GrantSnapshotDto {
  readonly policyId?: string;
  readonly policyVersion?: number;
  readonly schemaVersion: number;
  readonly name: string;
  readonly description?: string;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: PolicyTermDto;
  readonly coverage: PolicyCoverageDto;
  readonly replacementPolicy: ReplacementPolicy;
  readonly tracking: TrackingMode;
  readonly customActorId?: string;
  readonly customReason?: string;
}

export interface GrantSourceFactDto {
  readonly producer: string;
  readonly factKind: string;
  readonly factId: string;
  readonly sourceDocumentId?: string;
  readonly sourceLineId?: string;
  readonly unitId?: string;
}

export interface GrantEvidenceDto {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string;
  readonly addedAt: string;
  readonly actorId: string;
}

export interface ReplacementProvenanceDto {
  readonly previousGrantId: string;
  readonly claimId: string;
  readonly resolutionRevision: number;
  readonly lineId: string;
  readonly executionId: string;
  readonly transferId: string;
  readonly effectiveAt: string;
  readonly reference: {
    readonly source: string;
    readonly resourceType: string;
    readonly resourceId: string;
  };
}

export interface GrantDto {
  readonly id: string;
  readonly direction: Direction;
  readonly subject: GrantSubjectDto;
  readonly counterpartyId: string;
  readonly snapshot: GrantSnapshotDto;
  readonly origin: GrantOrigin;
  readonly recordedAt: string;
  readonly occurredAt?: string;
  readonly startsOn: PolicyStartsOn;
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly sourceFact?: GrantSourceFactDto;
  readonly actorId?: string;
  readonly reason?: string;
  readonly historicalState?: HistoricalGrantState;
  readonly historicalFactVerified: boolean;
  readonly evidence: readonly GrantEvidenceDto[];
  readonly replacementProvenance?: ReplacementProvenanceDto;
}

export type GrantSubjectInput =
  | {
      readonly kind: "quantity";
      readonly sellableId: string;
      readonly quantity: string;
      readonly physicalReferences?: readonly {
        readonly type: string;
        readonly value: string;
      }[];
    }
  | {
      readonly kind: "unit";
      readonly sellableId: string;
      readonly unitId: string;
      readonly quantity?: string;
      readonly physicalReferences?: readonly {
        readonly type: string;
        readonly value: string;
      }[];
    };

export interface PolicySnapshotReferenceInput {
  readonly source: "policy";
  readonly policyId: string;
  readonly policyVersion: number;
  readonly tracking: TrackingMode;
}

export interface CustomSnapshotInput {
  readonly source: "custom";
  readonly name: string;
  readonly description?: string | null;
  readonly startsOn: PolicyStartsOn;
  readonly term: PolicyTermDto;
  readonly coverage: PolicyCoverageInput;
  readonly replacementPolicy: ReplacementPolicy;
  readonly tracking: TrackingMode;
}

/** Snapshot congelado completo provisto por el host/mensaje (sin consultar la politica actual). */
export interface FrozenSnapshotInput {
  readonly source: "snapshot";
  readonly snapshot: unknown;
}

export type GrantSnapshotInput =
  PolicySnapshotReferenceInput | CustomSnapshotInput | FrozenSnapshotInput;

export interface GrantSourceFactInput {
  readonly producer: string;
  readonly factKind: string;
  readonly factId: string;
  readonly sourceDocumentId?: string | null;
  readonly sourceLineId?: string | null;
  readonly unitId?: string | null;
}

export interface GrantEvidenceInput {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string | null;
  readonly addedAt: string;
  readonly actorId: string;
}

export interface RegisterGrantInput {
  readonly id?: string;
  readonly direction: Direction;
  readonly subject: GrantSubjectInput;
  readonly counterpartyId: string;
  readonly snapshot: GrantSnapshotInput;
  readonly sourceFact: GrantSourceFactInput;
  readonly recordedAt?: string;
  readonly occurredAt?: string | null;
  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  readonly actorId?: string;
  readonly reason?: string;
  readonly evidence?: readonly GrantEvidenceInput[];
}

export interface RegisterManualGrantInput {
  readonly id?: string;
  readonly direction: Direction;
  readonly subject: GrantSubjectInput;
  readonly counterpartyId: string;
  readonly snapshot: PolicySnapshotReferenceInput;
  readonly actorId: string;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
  readonly occurredAt?: string | null;
  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  readonly sourceFact?: GrantSourceFactInput;
  readonly evidence?: readonly GrantEvidenceInput[];
}

export interface RegisterCustomGrantInput {
  readonly id?: string;
  readonly direction: Direction;
  readonly subject: GrantSubjectInput;
  readonly counterpartyId: string;
  readonly snapshot: CustomSnapshotInput;
  readonly actorId: string;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
  readonly occurredAt?: string | null;
  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  readonly sourceFact?: GrantSourceFactInput;
  readonly evidence?: readonly GrantEvidenceInput[];
}

export interface ImportGrantInput {
  readonly id?: string;
  readonly direction: Direction;
  readonly subject: GrantSubjectInput;
  readonly counterpartyId: string;
  readonly snapshot: GrantSnapshotInput;
  readonly sourceFact: GrantSourceFactInput;
  readonly actorId: string;
  readonly reason: string;
  readonly recordedAt?: string;
  readonly occurredAt?: string | null;
  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  readonly historicalState?: HistoricalGrantState | null;
  readonly historicalFactVerified?: boolean;
  readonly evidence?: readonly GrantEvidenceInput[];
}

export interface AddGrantEvidenceInput {
  readonly grantId: string;
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string | null;
  readonly addedAt?: string;
  readonly actorId: string;
}

export interface RemoveGrantEvidenceInput {
  readonly grantId: string;
  readonly documentId: string;
  readonly actorId: string;
  readonly reason: string;
  readonly removedAt?: string;
}

export interface CoverageBalanceDto {
  readonly granted: string;
  readonly pending: string;
  readonly reserved: string;
  readonly transferred: string;
  readonly terminated: string;
  readonly available: string;
}

export interface GrantActivationDto {
  readonly id: string;
  readonly trigger: PolicyStartsOn;
  readonly startsAt?: string;
  readonly pendingReason?: string;
  readonly factKey: string;
  readonly actorId?: string;
  readonly reason?: string;
  readonly recordedAt: string;
}

export interface GrantDateCorrectionDto {
  readonly id: string;
  readonly previousStartsAt?: string;
  readonly previousEndsAt?: string;
  readonly newStartsAt: string;
  readonly newEndsAt: string;
  readonly actorId: string;
  readonly reason: string;
  readonly factKey: string;
  readonly recordedAt: string;
}

export interface GrantCancellationDto {
  readonly id: string;
  readonly actorId: string;
  readonly reason: string;
  readonly factKey: string;
  readonly recordedAt: string;
}

export interface GrantLifecycleHistoryDto {
  readonly activations: readonly GrantActivationDto[];
  readonly dateCorrections: readonly GrantDateCorrectionDto[];
  readonly cancellation?: GrantCancellationDto;
}

export interface GrantCoverageDto {
  readonly grantId: string;
  readonly direction: Direction;
  readonly subject: GrantSubjectDto;
  readonly counterpartyId: string;
  readonly origin: GrantOrigin;
  readonly sourceFact?: GrantSourceFactDto;
  readonly startsOn: PolicyStartsOn;
  readonly status: GrantStatus;
  readonly pendingReason?: string;
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly at: string;
  readonly balance: CoverageBalanceDto;
  readonly cancelledAt?: string;
  readonly cancellationReason?: string;
  readonly replacementProvenance?: ReplacementProvenanceDto;
  readonly history: GrantLifecycleHistoryDto;
}

export interface ActivateGrantInput {
  readonly grantId: string;
  readonly startsAt?: string | null;
  readonly pendingReason?: string | null;
  readonly trigger?: PolicyStartsOn;
  readonly fact?: GrantSourceFactInput;
  readonly actorId?: string;
  readonly reason?: string;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
}

export interface CorrectGrantDatesInput {
  readonly grantId: string;
  readonly startsAt: string;
  readonly actorId: string;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
}

export interface CancelGrantInput {
  readonly grantId: string;
  readonly actorId: string;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
}

export interface GetCoverageInput {
  readonly grantId: string;
  readonly at: string;
}

export interface GrantSearchFilter {
  readonly direction?: Direction;
  readonly sellableId?: string;
  readonly counterpartyId?: string;
  readonly unitId?: string;
  readonly origin?: GrantOrigin;
  readonly sourceDocumentId?: string;
  readonly physicalReference?: { readonly type: string; readonly value: string };
}

export interface ListGrantsFilter extends GrantSearchFilter {
  readonly status?: GrantStatus;
  readonly at?: string;
}

export interface ListCoverageFilter extends GrantSearchFilter {
  readonly at: string;
  readonly status?: GrantStatus;
}

export interface ListExpiringGrantsInput extends GrantSearchFilter {
  readonly from: string;
  readonly to: string;
  readonly at?: string;
}

export interface GrantFactSliceInput {
  readonly kind: "quantity" | "unit";
  readonly sellableId: string;
  readonly quantity?: string;
  readonly unitId?: string;
}

export interface InvoiceGrantFactInput {
  readonly grantId: string;
  readonly factId: string;
  readonly sourceDocumentId: string;
  readonly sourceLineId?: string | null;
  readonly occurredAt: string;
  readonly slice: GrantFactSliceInput;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
}

export interface ActivationGrantFactInput {
  readonly grantId: string;
  readonly factId: string;
  readonly sourceDocumentId?: string | null;
  readonly sourceLineId?: string | null;
  readonly occurredAt: string;
  readonly slice: GrantFactSliceInput;
  readonly actorId: string;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
}
