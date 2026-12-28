import { ClaimId, GrantId } from "../shared/index.js";
import type { Quantity } from "../shared/index.js";
import { ExecutionReference, ExecutionRules } from "../executions/index.js";
import type { ReplacementPolicy } from "../policies/index.js";
import { CoverageTransferError } from "./errors.js";
import { CoverageTransferRules } from "./rules.js";

export interface CoverageTransferProps {
  readonly id: unknown;
  readonly sourceGrantId: unknown;
  readonly successorGrantId: unknown;
  readonly claimId: unknown;
  readonly resolutionRevision: unknown;
  readonly lineId: unknown;
  readonly executionId: unknown;
  readonly quantity: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
  readonly continuityPolicy: unknown;
  readonly successorStartsAt: unknown;
  readonly successorEndsAt: unknown;
  readonly actorId: unknown;
  readonly reason?: unknown;
  readonly reference: unknown;
}

/**
 * Hecho inmutable de transferencia de cobertura entre una garantia fuente y su sucesora.
 * Conserva cantidad exacta transferida, referencia opaca de entrega, continuidad congelada y
 * auditoria; no modifica la garantia fuente ni crea la sucesora por si solo.
 */
export class CoverageTransfer {
  readonly id: string;
  readonly sourceGrantId: GrantId;
  readonly successorGrantId: GrantId;
  readonly claimId: ClaimId;
  readonly resolutionRevision: number;
  readonly lineId: string;
  readonly executionId: string;
  readonly quantity: Quantity;
  readonly continuityPolicy: ReplacementPolicy;
  readonly actorId: string;
  readonly reason?: string;
  readonly reference: ExecutionReference;
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;
  readonly #successorStartsAt: Date;
  readonly #successorEndsAt: Date;

  private constructor(args: {
    readonly id: string;
    readonly sourceGrantId: GrantId;
    readonly successorGrantId: GrantId;
    readonly claimId: ClaimId;
    readonly resolutionRevision: number;
    readonly lineId: string;
    readonly executionId: string;
    readonly quantity: Quantity;
    readonly occurredAt: Date;
    readonly recordedAt: Date;
    readonly continuityPolicy: ReplacementPolicy;
    readonly successorStartsAt: Date;
    readonly successorEndsAt: Date;
    readonly actorId: string;
    readonly reason: string | undefined;
    readonly reference: ExecutionReference;
  }) {
    this.id = args.id;
    this.sourceGrantId = args.sourceGrantId;
    this.successorGrantId = args.successorGrantId;
    this.claimId = args.claimId;
    this.resolutionRevision = args.resolutionRevision;
    this.lineId = args.lineId;
    this.executionId = args.executionId;
    this.quantity = args.quantity;
    this.continuityPolicy = args.continuityPolicy;
    this.actorId = args.actorId;
    if (args.reason !== undefined) {
      this.reason = args.reason;
    }
    this.reference = args.reference;
    this.#occurredAt = args.occurredAt;
    this.#recordedAt = args.recordedAt;
    this.#successorStartsAt = args.successorStartsAt;
    this.#successorEndsAt = args.successorEndsAt;
    Object.freeze(this);
  }

  static create(props: CoverageTransferProps): CoverageTransfer {
    if (!isObject(props)) {
      throw CoverageTransferError.invalidTransfer();
    }
    const id = CoverageTransferRules.requireId(props.id);
    const sourceGrantId = requireGrantId(props.sourceGrantId);
    const successorGrantId = requireGrantId(props.successorGrantId);
    if (sourceGrantId.equals(successorGrantId)) {
      throw CoverageTransferError.invalidPeriod(
        "coverage transfer successor grant cannot equal its source grant",
      );
    }
    const claimId = requireClaimId(props.claimId);
    const resolutionRevision = CoverageTransferRules.requireRevision(props.resolutionRevision);
    const lineId = CoverageTransferRules.requireLineId(props.lineId);
    const executionId = CoverageTransferRules.requireExecutionId(props.executionId);
    const quantity = CoverageTransferRules.requireQuantity(props.quantity);
    const occurredAt = CoverageTransferRules.parseOccurredAt(props.occurredAt);
    const recordedAt = CoverageTransferRules.parseRecordedAt(props.recordedAt);
    const continuityPolicy = CoverageTransferRules.parseContinuityPolicy(props.continuityPolicy);
    const successorStartsAt = CoverageTransferRules.parseSuccessorStartsAt(props.successorStartsAt);
    const successorEndsAt = CoverageTransferRules.parseSuccessorEndsAt(props.successorEndsAt);
    const actorId = CoverageTransferRules.requireActorId(props.actorId);
    const reason = CoverageTransferRules.optionalReason(props.reason);
    const reference = ExecutionReference.from(props.reference);
    assertReplacementReference(reference);
    validateContinuity({
      continuityPolicy,
      occurredAt,
      recordedAt,
      successorStartsAt,
      successorEndsAt,
      reason,
    });
    return new CoverageTransfer({
      id,
      sourceGrantId,
      successorGrantId,
      claimId,
      resolutionRevision,
      lineId,
      executionId,
      quantity,
      occurredAt,
      recordedAt,
      continuityPolicy,
      successorStartsAt,
      successorEndsAt,
      actorId,
      reason,
      reference,
    });
  }

  static rehydrate(props: CoverageTransferProps): CoverageTransfer {
    return CoverageTransfer.create(props);
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  get successorStartsAt(): Date {
    return new Date(this.#successorStartsAt.getTime());
  }

  get successorEndsAt(): Date {
    return new Date(this.#successorEndsAt.getTime());
  }

  /** Instante efectivo de la transferencia: cuenta cuando ocurrio y se registro. */
  get effectiveAt(): Date {
    return new Date(Math.max(this.#occurredAt.getTime(), this.#recordedAt.getTime()));
  }

  equals(other: CoverageTransfer): boolean {
    return (
      other instanceof CoverageTransfer &&
      this.id === other.id &&
      this.sourceGrantId.equals(other.sourceGrantId) &&
      this.successorGrantId.equals(other.successorGrantId) &&
      this.claimId.equals(other.claimId) &&
      this.resolutionRevision === other.resolutionRevision &&
      this.lineId === other.lineId &&
      this.executionId === other.executionId &&
      this.quantity.equals(other.quantity) &&
      this.#occurredAt.getTime() === other.#occurredAt.getTime() &&
      this.#recordedAt.getTime() === other.#recordedAt.getTime() &&
      this.continuityPolicy === other.continuityPolicy &&
      this.#successorStartsAt.getTime() === other.#successorStartsAt.getTime() &&
      this.#successorEndsAt.getTime() === other.#successorEndsAt.getTime() &&
      this.actorId === other.actorId &&
      this.reason === other.reason &&
      this.reference.equals(other.reference)
    );
  }
}

function validateContinuity(args: {
  readonly continuityPolicy: ReplacementPolicy;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
  readonly successorStartsAt: Date;
  readonly successorEndsAt: Date;
  readonly reason: string | undefined;
}): void {
  const startsMs = args.successorStartsAt.getTime();
  const endsMs = args.successorEndsAt.getTime();
  const occurredMs = args.occurredAt.getTime();
  const effectiveMs = Math.max(occurredMs, args.recordedAt.getTime());
  if (args.continuityPolicy === "remaining") {
    if (startsMs !== occurredMs) {
      throw CoverageTransferError.invalidPeriod(
        "remaining continuity starts the successor at the real delivery instant",
      );
    }
    return;
  }
  if (args.continuityPolicy === "restart") {
    if (startsMs !== occurredMs) {
      throw CoverageTransferError.invalidPeriod(
        "restart continuity starts the successor at the real delivery instant",
      );
    }
  }
  // Manual no puede solaparse con la cobertura previa a la transferencia: su fecha explicita
  // nunca empieza antes del instante efectivo (max occurredAt/recordedAt).
  if (args.continuityPolicy === "manual" && startsMs < effectiveMs) {
    throw CoverageTransferError.invalidPeriod(
      "manual replacement successor cannot start before the effective transfer instant",
    );
  }
  if (endsMs <= startsMs) {
    throw CoverageTransferError.invalidPeriod(
      "replacement continuity requires a positive coverage interval",
    );
  }
  if (args.continuityPolicy === "manual" && args.reason === undefined) {
    throw CoverageTransferError.invalidPeriod(
      "manual replacement continuity requires an explicit non-empty reason",
    );
  }
}

function assertReplacementReference(reference: ExecutionReference): void {
  if (reference.source !== "host" || reference.resourceType !== "replacement-delivery") {
    throw CoverageTransferError.invalidReference();
  }
  try {
    ExecutionRules.assertReferenceContract("replacement", reference);
  } catch {
    throw CoverageTransferError.invalidReference();
  }
}

function requireGrantId(value: unknown): GrantId {
  if (!(value instanceof GrantId)) {
    throw CoverageTransferError.invalidGrantId();
  }
  return value;
}

function requireClaimId(value: unknown): ClaimId {
  if (!(value instanceof ClaimId)) {
    throw CoverageTransferError.invalidClaimId();
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
