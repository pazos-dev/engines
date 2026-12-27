import type {
  CoverageTransfer,
  GrantActivationFact,
  GrantCancellation,
  GrantSourceFact,
  WarrantyGrant,
  WarrantySubject,
} from "../../domain/index.js";
import type { OutboxMessageRequest } from "../shared/index.js";
import type { GrantInvoiceSliceFact } from "./ports.js";

export const GRANT_REGISTERED_TOPIC = "warranty.grant-registered";
export const GRANT_ACTIVATED_TOPIC = "warranty.grant-activated";
export const GRANT_CANCELLED_TOPIC = "warranty.grant-cancelled";
export const COVERAGE_TRANSFERRED_TOPIC = "warranty.coverage-transferred";
const GRANT_EVENT_PAYLOAD_VERSION = 1;

/** Evento minimo de alta de garantia; no serializa el agregado ni el snapshot completo. */
export function buildGrantRegisteredEvent(grant: WarrantyGrant): OutboxMessageRequest {
  const payload: Record<string, unknown> = {
    payloadVersion: GRANT_EVENT_PAYLOAD_VERSION,
    grantId: grant.id.value,
    direction: grant.direction,
    origin: grant.origin,
    subject: subjectPayload(grant.subject),
    counterpartyId: grant.counterpartyId.value,
  };
  if (grant.sourceFact !== undefined) {
    payload.sourceFact = sourceFactPayload(grant.sourceFact);
  }
  payload.snapshotRef = {
    ...(grant.snapshot.policyId !== undefined ? { policyId: grant.snapshot.policyId.value } : {}),
    ...(grant.snapshot.policyVersion !== undefined
      ? { policyVersion: grant.snapshot.policyVersion }
      : {}),
    schemaVersion: grant.snapshot.schemaVersion,
    tracking: grant.snapshot.tracking,
  };
  if (grant.occurredAt !== undefined) {
    payload.occurredAt = grant.occurredAt.toISOString();
  }
  if (grant.startsAt !== undefined) {
    payload.startsAt = grant.startsAt.toISOString();
  }
  if (grant.endsAt !== undefined) {
    payload.endsAt = grant.endsAt.toISOString();
  }
  payload.recordedAt = grant.recordedAt.toISOString();

  return {
    id: `grant-registered:${grant.id.value}`,
    topic: GRANT_REGISTERED_TOPIC,
    aggregateId: grant.id.value,
    idempotencyKey: `grant:${grant.id.value}:registered`,
    payload,
  };
}

/** Evento de activacion con fecha concreta; nunca se emite para activaciones pendientes. */
export function buildGrantActivatedEvent(
  grant: WarrantyGrant,
  activation: GrantActivationFact,
): OutboxMessageRequest {
  const startsAt = activation.startsAt;
  if (startsAt === undefined) {
    throw new Error("invariant: activated grant event requires a concrete startsAt");
  }
  return {
    id: `grant-activated:${grant.id.value}:${activation.id}`,
    topic: GRANT_ACTIVATED_TOPIC,
    aggregateId: grant.id.value,
    idempotencyKey: `grant:${grant.id.value}:activated:${activation.id}`,
    payload: {
      payloadVersion: GRANT_EVENT_PAYLOAD_VERSION,
      grantId: grant.id.value,
      activationId: activation.id,
      trigger: activation.trigger,
      startsAt: startsAt.toISOString(),
      endsAt: grant.snapshot.term.endsAt(startsAt).toISOString(),
      recordedAt: activation.recordedAt.toISOString(),
    },
  };
}

/** Evento de activacion por slice de factura con cantidad/unidad y documento de origen. */
export function buildGrantActivatedSliceEvent(
  grant: WarrantyGrant,
  activation: GrantActivationFact,
  slice: GrantInvoiceSliceFact,
): OutboxMessageRequest {
  const activationStartsAt = activation.startsAt;
  if (activationStartsAt === undefined) {
    throw new Error(
      "invariant: activated grant slice event requires a concrete activation startsAt",
    );
  }
  if (slice.quantity === undefined && slice.unitId === undefined) {
    throw new Error("invariant: invoice slice event requires quantity or unitId");
  }
  const quantity = slice.quantity?.toDecimal() ?? "1";
  return {
    id: `grant-activated:${grant.id.value}:${slice.factId}`,
    topic: GRANT_ACTIVATED_TOPIC,
    aggregateId: grant.id.value,
    idempotencyKey: `grant:${grant.id.value}:activated:${slice.factId}`,
    payload: {
      payloadVersion: GRANT_EVENT_PAYLOAD_VERSION,
      grantId: grant.id.value,
      activationId: activation.id,
      trigger: "invoice",
      startsAt: slice.occurredAt.toISOString(),
      endsAt: grant.snapshot.term.endsAt(slice.occurredAt).toISOString(),
      recordedAt: slice.recordedAt.toISOString(),
      factId: slice.factId,
      quantity,
      ...(slice.unitId !== undefined ? { unitId: slice.unitId.value } : {}),
      sourceDocumentId: slice.sourceDocumentId,
      ...(slice.sourceLineId !== undefined ? { sourceLineId: slice.sourceLineId } : {}),
    },
  };
}

/** Evento de anulacion explicita; identifica el hecho de anulacion y su actor/motivo. */
export function buildGrantCancelledEvent(cancellation: GrantCancellation): OutboxMessageRequest {
  return {
    id: `grant-cancelled:${cancellation.grantId.value}:${cancellation.id}`,
    topic: GRANT_CANCELLED_TOPIC,
    aggregateId: cancellation.grantId.value,
    idempotencyKey: `grant:${cancellation.grantId.value}:cancelled:${cancellation.id}`,
    payload: {
      payloadVersion: GRANT_EVENT_PAYLOAD_VERSION,
      grantId: cancellation.grantId.value,
      cancellationId: cancellation.id,
      actorId: cancellation.actorId,
      reason: cancellation.reason,
      recordedAt: cancellation.recordedAt.toISOString(),
    },
  };
}

/** Evento minimo de transferencia de cobertura por reemplazo con referencia comercial opaca. */
export function buildCoverageTransferredEvent(transfer: CoverageTransfer): OutboxMessageRequest {
  return {
    id: `coverage-transferred:${transfer.id}`,
    topic: COVERAGE_TRANSFERRED_TOPIC,
    aggregateId: transfer.sourceGrantId.value,
    idempotencyKey: `coverage:${transfer.id}:transferred`,
    payload: {
      payloadVersion: GRANT_EVENT_PAYLOAD_VERSION,
      transferId: transfer.id,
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
      startsAt: transfer.successorStartsAt.toISOString(),
      endsAt: transfer.successorEndsAt.toISOString(),
      reference: transfer.reference.toJSON(),
    },
  };
}

function subjectPayload(subject: WarrantySubject): Record<string, unknown> {
  if (subject.kind === "quantity") {
    return {
      kind: "quantity",
      sellableId: subject.sellableId.value,
      quantity: subject.quantity.toDecimal(),
    };
  }
  const unitId = subject.unitId;
  if (unitId === undefined) {
    throw new Error("invariant: unit warranty subject requires a unitId");
  }
  return {
    kind: "unit",
    sellableId: subject.sellableId.value,
    unitId: unitId.value,
  };
}

function sourceFactPayload(sourceFact: GrantSourceFact): Record<string, unknown> {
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
