import type {
  ClaimExternalAuthorization,
  ClaimTransition,
  EvidenceReference,
  WarrantyClaim,
} from "../../domain/index.js";
import type {
  ClaimDto,
  ClaimEvidenceDto,
  ClaimExternalAuthorizationDto,
  ClaimTransitionDto,
} from "./dto.js";

export function claimToDto(claim: WarrantyClaim): ClaimDto {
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
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
