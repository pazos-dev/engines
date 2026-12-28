import { compareUtf8 } from "../shared/pagination/cursor.js";
import type {
  ClaimExternalAuthorization,
  ClaimResolution,
  ClaimTransition,
  CoverageTransfer,
  EvidenceReference,
  ResolutionLine,
  WarrantyClaim,
  WarrantyExecution,
} from "../../domain/index.js";
import type {
  ClaimDto,
  ClaimEvidenceDto,
  ClaimExecutionDto,
  ClaimExternalAuthorizationDto,
  CoverageTransferDto,
  ClaimResolutionDto,
  ClaimTransitionDto,
  ResolutionLineDto,
} from "./dto.js";

export function claimToDto(claim: WarrantyClaim, currentResolutionRevision?: number): ClaimDto {
  const closedAt = claim.closedAt;
  const relatedClaimId = claim.relatedClaimId;
  const externalAuthorization = claim.externalAuthorization;
  return {
    id: claim.id.value,
    grantId: claim.grantId.value,
    counterpartyId: claim.counterpartyId.value,
    quantity: claim.quantity.toDecimal(),
    description: claim.description,
    evidence: claim.evidence
      .map(evidenceToDto)
      .toSorted((left, right) => compareText(left.documentId, right.documentId)),
    status: claim.status,
    actorId: claim.actorId,
    openedAt: claim.openedAt.toISOString(),
    ...(closedAt !== undefined ? { closedAt: closedAt.toISOString() } : {}),
    version: claim.version,
    history: claim.history.map(transitionToDto),
    ...(relatedClaimId !== undefined ? { relatedClaimId: relatedClaimId.value } : {}),
    ...(externalAuthorization !== undefined
      ? { externalAuthorization: authorizationToDto(externalAuthorization) }
      : {}),
    ...(currentResolutionRevision !== undefined ? { currentResolutionRevision } : {}),
  };
}

export function resolutionLineToDto(line: ResolutionLine): ResolutionLineDto {
  return {
    lineId: line.lineId,
    kind: line.kind,
    quantity: line.quantity.toDecimal(),
    effect: line.effect,
    ...(line.description !== undefined ? { description: line.description } : {}),
    ...(line.notes !== undefined ? { notes: line.notes } : {}),
  };
}

export function resolutionToDto(resolution: ClaimResolution): ClaimResolutionDto {
  return {
    claimId: resolution.claimId.value,
    revision: resolution.revision,
    lines: resolution.lines.map(resolutionLineToDto),
    effectiveQuantity: resolution.effectiveQuantity().toDecimal(),
    reservedQuantity: resolution.reservedQuantity().toDecimal(),
    allRejected: resolution.allRejected,
    actorId: resolution.actorId,
    reason: resolution.reason,
    recordedAt: resolution.recordedAt.toISOString(),
  };
}

export function executionToDto(execution: WarrantyExecution): ClaimExecutionDto {
  return {
    id: execution.id,
    grantId: execution.grantId.value,
    claimId: execution.claimId.value,
    revision: execution.revision,
    lineId: execution.lineId,
    kind: execution.kind,
    effect: execution.effect,
    quantity: execution.quantity.toDecimal(),
    reference: execution.reference.toJSON(),
    occurredAt: execution.occurredAt.toISOString(),
    recordedAt: execution.recordedAt.toISOString(),
    ...(execution.actorId !== undefined ? { actorId: execution.actorId } : {}),
    ...(execution.process !== undefined ? { process: execution.process } : {}),
  };
}

export function coverageTransferToDto(transfer: CoverageTransfer): CoverageTransferDto {
  return {
    id: transfer.id,
    sourceGrantId: transfer.sourceGrantId.value,
    successorGrantId: transfer.successorGrantId.value,
    claimId: transfer.claimId.value,
    resolutionRevision: transfer.resolutionRevision,
    lineId: transfer.lineId,
    executionId: transfer.executionId,
    quantity: transfer.quantity.toDecimal(),
    occurredAt: transfer.occurredAt.toISOString(),
    recordedAt: transfer.recordedAt.toISOString(),
    continuityPolicy: transfer.continuityPolicy,
    successorStartsAt: transfer.successorStartsAt.toISOString(),
    successorEndsAt: transfer.successorEndsAt.toISOString(),
    actorId: transfer.actorId,
    ...(transfer.reason !== undefined ? { reason: transfer.reason } : {}),
    reference: transfer.reference.toJSON(),
  };
}

export function evidenceToDto(reference: EvidenceReference): ClaimEvidenceDto {
  return {
    documentId: reference.documentId,
    kind: reference.kind,
    ...(reference.description !== undefined ? { description: reference.description } : {}),
    addedAt: reference.addedAt.toISOString(),
    actorId: reference.actorId,
  };
}

export function transitionToDto(transition: ClaimTransition): ClaimTransitionDto {
  const reason = transition.reason;
  const authorization = transition.externalAuthorization;
  return {
    previousStatus: transition.previousStatus,
    newStatus: transition.newStatus,
    at: transition.at.toISOString(),
    actorId: transition.actorId,
    ...(reason !== undefined ? { reason } : {}),
    ...(authorization !== undefined
      ? { externalAuthorization: authorizationToDto(authorization) }
      : {}),
  };
}

export function authorizationToDto(
  authorization: ClaimExternalAuthorization,
): ClaimExternalAuthorizationDto {
  return {
    reference: authorization.reference,
    reason: authorization.reason,
    evidenceDocumentId: authorization.evidenceDocumentId,
  };
}

function compareText(left: string, right: string): number {
  return compareUtf8(left, right);
}
