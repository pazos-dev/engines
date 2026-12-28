import { Decimal } from "@pazos-dev/money";
import type { ClaimResolution, WarrantyClaim, WarrantyExecution } from "../../domain/index.js";
import type { OutboxMessageRequest, OutboxPayload } from "../shared/index.js";

export const CLAIM_OPENED_TOPIC = "warranty.claim-opened";
export const CLAIM_APPROVED_TOPIC = "warranty.claim-approved";
export const CLAIM_REJECTED_TOPIC = "warranty.claim-rejected";
export const CLAIM_CANCELLED_TOPIC = "warranty.claim-cancelled";
export const CLAIM_RESOLVED_TOPIC = "warranty.claim-resolved";
export const RESOLUTION_REVISED_TOPIC = "warranty.resolution-revised";
export const EXECUTION_CONFIRMED_TOPIC = "warranty.execution-confirmed";
export const COVERAGE_TERMINATED_TOPIC = "warranty.coverage-terminated";
const CLAIM_EVENT_PAYLOAD_VERSION = 1;

export type ClaimResolvedCause = "execution" | "replacement" | "resolution-revised";

export interface ReplacementExecutionEventLink {
  readonly successorGrantId: string;
  readonly transferId: string;
}

/** Payload puro y minimo del alta de reclamo; sin agregado ni companyId. */
export function claimOpenedPayload(claim: WarrantyClaim): OutboxPayload {
  if (claim.status !== "open") {
    throw new Error("invariant: claim-opened payload requires an open claim");
  }
  const evidenceDocumentIds = claim.evidence.map((item) => item.documentId).toSorted();
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    claimId: claim.id.value,
    grantId: claim.grantId.value,
    counterpartyId: claim.counterpartyId.value,
    quantity: claim.quantity.toDecimal(),
    status: "open",
    version: claim.version,
    actorId: claim.actorId,
    openedAt: claim.openedAt.toISOString(),
    ...(claim.relatedClaimId !== undefined ? { relatedClaimId: claim.relatedClaimId.value } : {}),
    ...(evidenceDocumentIds.length > 0 ? { evidenceDocumentIds } : {}),
  };
}

/** Payload de aprobacion; solo lineas efectivas, nunca implica ejecucion ni completitud. */
export function claimApprovedPayload(
  claim: WarrantyClaim,
  resolution: ClaimResolution,
): OutboxPayload {
  const transition = requireLastTransition(claim, "approved");
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    claimId: claim.id.value,
    grantId: claim.grantId.value,
    status: "approved",
    version: claim.version,
    resolutionRevision: resolution.revision,
    lines: effectiveResolutionLines(resolution),
    reservedQuantity: resolution.reservedQuantity().toDecimal(),
    actorId: transition.actorId,
    recordedAt: transition.at.toISOString(),
  };
}

export function claimRejectedPayload(
  claim: WarrantyClaim,
  resolutionRevision: number,
): OutboxPayload {
  const transition = requireLastTransition(claim, "rejected");
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    claimId: claim.id.value,
    grantId: claim.grantId.value,
    status: "rejected",
    version: claim.version,
    resolutionRevision,
    actorId: transition.actorId,
    ...(transition.reason !== undefined ? { reason: transition.reason } : {}),
    closedAt: requireClosedAt(claim).toISOString(),
  };
}

export function claimCancelledPayload(claim: WarrantyClaim): OutboxPayload {
  const transition = requireLastTransition(claim, "cancelled");
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    claimId: claim.id.value,
    grantId: claim.grantId.value,
    status: "cancelled",
    version: claim.version,
    actorId: transition.actorId,
    ...(transition.reason !== undefined ? { reason: transition.reason } : {}),
    closedAt: requireClosedAt(claim).toISOString(),
  };
}

export function claimResolvedPayload(
  claim: WarrantyClaim,
  resolutionRevision: number,
  cause: ClaimResolvedCause,
  executionId?: string,
): OutboxPayload {
  const transition = requireLastTransition(claim, "resolved");
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    claimId: claim.id.value,
    grantId: claim.grantId.value,
    status: "resolved",
    version: claim.version,
    resolutionRevision,
    closedAt: requireClosedAt(claim).toISOString(),
    actorId: transition.actorId,
    cause,
    ...(executionId !== undefined ? { executionId } : {}),
  };
}

export function resolutionRevisedPayload(resolution: ClaimResolution): OutboxPayload;
export function resolutionRevisedPayload(
  claim: WarrantyClaim,
  resolution: ClaimResolution,
  executions: readonly WarrantyExecution[],
): OutboxPayload;
export function resolutionRevisedPayload(
  claimOrResolution: WarrantyClaim | ClaimResolution,
  resolved?: ClaimResolution,
  executions?: readonly WarrantyExecution[],
): OutboxPayload {
  const resolution = resolved ?? (claimOrResolution as ClaimResolution);
  const claim = resolved === undefined ? undefined : (claimOrResolution as WarrantyClaim);
  if (claim !== undefined && !claim.id.equals(resolution.claimId)) {
    throw new Error("invariant: resolution and claim must share claimId");
  }
  const executedByLine = executedQuantityByLine(executions ?? []);
  const zero = Decimal.fromDecimal("0");
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    claimId: resolution.claimId.value,
    ...(claim !== undefined ? { claimStatus: claim.status, version: claim.version } : {}),
    revision: resolution.revision,
    lines: resolution.lines.map((line) => {
      const total = Decimal.fromDecimal(line.quantity.toDecimal());
      const executed = line.isReject ? zero : (executedByLine.get(line.lineId) ?? zero);
      const rawPending = total.subtract(executed);
      const pending = line.isReject || rawPending.compare(zero) < 0 ? zero : rawPending;
      return {
        lineId: line.lineId,
        kind: line.kind,
        quantity: line.quantity.toDecimal(),
        effect: line.effect,
        ...(claim !== undefined
          ? { executedQuantity: executed.toDecimal(), pendingQuantity: pending.toDecimal() }
          : {}),
        ...(line.description !== undefined ? { description: line.description } : {}),
      };
    }),
    effectiveQuantity: resolution.effectiveQuantity().toDecimal(),
    allRejected: resolution.allRejected,
    actorId: resolution.actorId,
    reason: resolution.reason,
    recordedAt: resolution.recordedAt.toISOString(),
  };
}

export function executionConfirmedPayload(
  execution: WarrantyExecution,
  claim: WarrantyClaim,
  replacement?: ReplacementExecutionEventLink,
): OutboxPayload {
  if (!execution.claimId.equals(claim.id)) {
    throw new Error("invariant: execution and claim must share claimId");
  }
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    executionId: execution.id,
    claimId: execution.claimId.value,
    grantId: execution.grantId.value,
    resolutionRevision: execution.revision,
    lineId: execution.lineId,
    kind: execution.kind,
    effect: execution.effect,
    quantity: execution.quantity.toDecimal(),
    reference: execution.reference.toJSON(),
    occurredAt: execution.occurredAt.toISOString(),
    recordedAt: execution.recordedAt.toISOString(),
    ...(execution.actorId !== undefined ? { actorId: execution.actorId } : {}),
    ...(execution.process !== undefined ? { process: execution.process } : {}),
    claimStatus: claim.status,
    claimVersion: claim.version,
    ...(replacement !== undefined
      ? {
          successorGrantId: replacement.successorGrantId,
          transferId: replacement.transferId,
        }
      : {}),
  };
}

export function coverageTerminatedPayload(execution: WarrantyExecution): OutboxPayload {
  if (execution.effect !== "terminate") {
    throw new Error("invariant: coverage-terminated payload requires terminate effect");
  }
  if (execution.actorId === undefined) {
    throw new Error("invariant: coverage-terminated payload requires actorId");
  }
  return {
    payloadVersion: CLAIM_EVENT_PAYLOAD_VERSION,
    grantId: execution.grantId.value,
    claimId: execution.claimId.value,
    executionId: execution.id,
    kind: execution.kind,
    effect: "terminate",
    quantity: execution.quantity.toDecimal(),
    occurredAt: execution.occurredAt.toISOString(),
    recordedAt: execution.recordedAt.toISOString(),
    actorId: execution.actorId,
  };
}

export function buildClaimOpenedEvent(claim: WarrantyClaim): OutboxMessageRequest {
  return {
    id: `claim-opened:${claim.id.value}`,
    topic: CLAIM_OPENED_TOPIC,
    aggregateId: claim.id.value,
    idempotencyKey: `claim:${claim.id.value}:opened`,
    payload: claimOpenedPayload(claim),
  };
}

export function buildClaimApprovedEvent(
  claim: WarrantyClaim,
  resolution: ClaimResolution,
): OutboxMessageRequest {
  return {
    id: `claim-approved:${claim.id.value}:${claim.version}`,
    topic: CLAIM_APPROVED_TOPIC,
    aggregateId: claim.id.value,
    idempotencyKey: `claim:${claim.id.value}:approved:${claim.version}`,
    payload: claimApprovedPayload(claim, resolution),
  };
}

export function buildClaimRejectedEvent(
  claim: WarrantyClaim,
  resolutionRevision: number,
): OutboxMessageRequest {
  return {
    id: `claim-rejected:${claim.id.value}:${claim.version}`,
    topic: CLAIM_REJECTED_TOPIC,
    aggregateId: claim.id.value,
    idempotencyKey: `claim:${claim.id.value}:rejected:${claim.version}`,
    payload: claimRejectedPayload(claim, resolutionRevision),
  };
}

export function buildClaimCancelledEvent(claim: WarrantyClaim): OutboxMessageRequest {
  return {
    id: `claim-cancelled:${claim.id.value}:${claim.version}`,
    topic: CLAIM_CANCELLED_TOPIC,
    aggregateId: claim.id.value,
    idempotencyKey: `claim:${claim.id.value}:cancelled:${claim.version}`,
    payload: claimCancelledPayload(claim),
  };
}

export function buildClaimResolvedEvent(
  claim: WarrantyClaim,
  resolutionRevision: number,
  cause: ClaimResolvedCause,
  executionId?: string,
): OutboxMessageRequest {
  return {
    id: `claim-resolved:${claim.id.value}:${claim.version}`,
    topic: CLAIM_RESOLVED_TOPIC,
    aggregateId: claim.id.value,
    idempotencyKey: `claim:${claim.id.value}:resolved:${claim.version}`,
    payload: claimResolvedPayload(claim, resolutionRevision, cause, executionId),
  };
}

export function buildResolutionRevisedEvent(resolution: ClaimResolution): OutboxMessageRequest;
export function buildResolutionRevisedEvent(
  claim: WarrantyClaim,
  resolution: ClaimResolution,
  executions: readonly WarrantyExecution[],
): OutboxMessageRequest;
export function buildResolutionRevisedEvent(
  claimOrResolution: WarrantyClaim | ClaimResolution,
  resolution?: ClaimResolution,
  executions?: readonly WarrantyExecution[],
): OutboxMessageRequest {
  const target = resolution ?? (claimOrResolution as ClaimResolution);
  return {
    id: `claim-resolution-revised:${target.claimId.value}:${target.revision}`,
    topic: RESOLUTION_REVISED_TOPIC,
    aggregateId: target.claimId.value,
    idempotencyKey: `claim:${target.claimId.value}:resolution:${target.revision}`,
    payload:
      resolution === undefined
        ? resolutionRevisedPayload(target)
        : resolutionRevisedPayload(
            claimOrResolution as WarrantyClaim,
            resolution,
            executions ?? [],
          ),
  };
}

export function buildExecutionConfirmedEvent(
  execution: WarrantyExecution,
  claim: WarrantyClaim,
  replacement?: ReplacementExecutionEventLink,
): OutboxMessageRequest {
  return {
    id: `claim-execution-confirmed:${execution.id}`,
    topic: EXECUTION_CONFIRMED_TOPIC,
    aggregateId: execution.claimId.value,
    idempotencyKey: `execution:${execution.id}:confirmed`,
    payload: executionConfirmedPayload(execution, claim, replacement),
  };
}

export function buildCoverageTerminatedEvent(execution: WarrantyExecution): OutboxMessageRequest {
  return {
    id: `coverage-terminated:${execution.id}`,
    topic: COVERAGE_TERMINATED_TOPIC,
    aggregateId: execution.grantId.value,
    idempotencyKey: `execution:${execution.id}:coverage-terminated`,
    payload: coverageTerminatedPayload(execution),
  };
}

function executedQuantityByLine(executions: readonly WarrantyExecution[]): Map<string, Decimal> {
  const byLine = new Map<string, Decimal>();
  for (const execution of executions) {
    const current = byLine.get(execution.lineId) ?? Decimal.fromDecimal("0");
    byLine.set(execution.lineId, current.add(Decimal.fromDecimal(execution.quantity.toDecimal())));
  }
  return byLine;
}

function requireLastTransition(
  claim: WarrantyClaim,
  expectedStatus: WarrantyClaim["status"],
): NonNullable<WarrantyClaim["history"][number]> {
  if (claim.status !== expectedStatus) {
    throw new Error(
      `invariant: claim event requires status ${expectedStatus}, received ${claim.status}`,
    );
  }
  const transition = claim.history.at(-1);
  if (transition === undefined || transition.newStatus !== expectedStatus) {
    throw new Error(`invariant: claim status ${expectedStatus} requires its transition in history`);
  }
  return transition;
}

function requireClosedAt(claim: WarrantyClaim): Date {
  const closedAt = claim.closedAt;
  if (closedAt === undefined) {
    throw new Error(`invariant: terminal claim ${claim.status} requires closedAt`);
  }
  return closedAt;
}

function effectiveResolutionLines(resolution: ClaimResolution): readonly OutboxPayload[] {
  return resolution.lines
    .filter((line) => !line.isReject)
    .map((line) => ({
      lineId: line.lineId,
      kind: line.kind,
      quantity: line.quantity.toDecimal(),
      effect: line.effect,
    }));
}
