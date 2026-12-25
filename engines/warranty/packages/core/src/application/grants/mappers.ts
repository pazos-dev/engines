import type {
  EvidenceReference,
  WarrantyGrant,
  WarrantyPolicySnapshot,
  WarrantySubject,
} from "../../domain/index.js";
import type {
  GrantDto,
  GrantEvidenceDto,
  GrantSnapshotDto,
  GrantSourceFactDto,
  GrantSubjectDto,
} from "./dto.js";

export function grantToDto(grant: WarrantyGrant): GrantDto {
  return {
    id: grant.id.value,
    direction: grant.direction,
    subject: subjectToDto(grant.subject),
    counterpartyId: grant.counterpartyId.value,
    snapshot: snapshotToDto(grant.snapshot),
    origin: grant.origin,
    recordedAt: grant.recordedAt.toISOString(),
    ...(grant.occurredAt !== undefined ? { occurredAt: grant.occurredAt.toISOString() } : {}),
    startsOn: grant.startsOn,
    ...(grant.startsAt !== undefined ? { startsAt: grant.startsAt.toISOString() } : {}),
    ...(grant.endsAt !== undefined ? { endsAt: grant.endsAt.toISOString() } : {}),
    ...(grant.sourceFact !== undefined ? { sourceFact: sourceFactToDto(grant.sourceFact) } : {}),
    ...(grant.actorId !== undefined ? { actorId: grant.actorId } : {}),
    ...(grant.reason !== undefined ? { reason: grant.reason } : {}),
    ...(grant.historicalState !== undefined ? { historicalState: grant.historicalState } : {}),
    historicalFactVerified: grant.historicalFactVerified,
    evidence: grant.evidence
      .map(evidenceToDto)
      .toSorted((left, right) => compareText(left.documentId, right.documentId)),
  };
}

function subjectToDto(subject: WarrantySubject): GrantSubjectDto {
  return {
    kind: subject.kind,
    sellableId: subject.sellableId.value,
    quantity: subject.quantity.toDecimal(),
    ...(subject.unitId !== undefined ? { unitId: subject.unitId.value } : {}),
    physicalReferences: subject.physicalReferences.map((reference) => reference.toJSON()),
  };
}

function snapshotToDto(snapshot: WarrantyPolicySnapshot): GrantSnapshotDto {
  return {
    ...(snapshot.policyId !== undefined ? { policyId: snapshot.policyId.value } : {}),
    ...(snapshot.policyVersion !== undefined ? { policyVersion: snapshot.policyVersion } : {}),
    schemaVersion: snapshot.schemaVersion,
    name: snapshot.name,
    ...(snapshot.description !== undefined ? { description: snapshot.description } : {}),
    direction: snapshot.direction,
    startsOn: snapshot.startsOn,
    term: { length: snapshot.term.length, unit: snapshot.term.unit },
    coverage: {
      description: snapshot.coverage.description,
      inclusions: [...snapshot.coverage.inclusions],
      exclusions: [...snapshot.coverage.exclusions],
    },
    replacementPolicy: snapshot.replacementPolicy,
    tracking: snapshot.tracking,
    ...(snapshot.customActorId !== undefined ? { customActorId: snapshot.customActorId } : {}),
    ...(snapshot.customReason !== undefined ? { customReason: snapshot.customReason } : {}),
  };
}

function sourceFactToDto(sourceFact: NonNullable<WarrantyGrant["sourceFact"]>): GrantSourceFactDto {
  return {
    producer: sourceFact.producer,
    factKind: sourceFact.factKind,
    factId: sourceFact.factId,
    ...(sourceFact.sourceDocumentId !== undefined
      ? { sourceDocumentId: sourceFact.sourceDocumentId }
      : {}),
    ...(sourceFact.sourceLineId !== undefined ? { sourceLineId: sourceFact.sourceLineId } : {}),
    ...(sourceFact.unitId !== undefined ? { unitId: sourceFact.unitId.value } : {}),
  };
}

function evidenceToDto(evidence: EvidenceReference): GrantEvidenceDto {
  return {
    documentId: evidence.documentId,
    kind: evidence.kind,
    ...(evidence.description !== undefined ? { description: evidence.description } : {}),
    addedAt: evidence.addedAt.toISOString(),
    actorId: evidence.actorId,
  };
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
