import { ClaimId, GrantId } from "../shared/index.js";
import type { Quantity } from "../shared/index.js";
import { ExecutionError } from "./errors.js";
import { ExecutionReference } from "./execution-reference.js";
import { ExecutionRules } from "./rules.js";
import type { ResolutionEffect, ResolutionLineKind } from "../resolutions/index.js";

export interface WarrantyExecutionProps {
  readonly id: unknown;
  readonly grantId: unknown;
  readonly claimId: unknown;
  readonly revision: unknown;
  readonly lineId: unknown;
  readonly kind: unknown;
  readonly effect?: unknown;
  readonly quantity: unknown;
  readonly reference: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
  readonly actorId?: unknown;
  readonly process?: unknown;
}

/**
 * Ejecucion parcial confirmada de una linea de resolucion de reclamo.
 * Inmutable: conserva snapshot de kind/effect, cantidad exacta, referencia opaca al hecho del host,
 * instante efectivo `occurredAt` y de registro `recordedAt`; no lee reloj ni hace I/O.
 */
export class WarrantyExecution {
  readonly id: string;
  readonly grantId: GrantId;
  readonly claimId: ClaimId;
  readonly revision: number;
  readonly lineId: string;
  readonly kind: ResolutionLineKind;
  readonly effect: ResolutionEffect;
  readonly quantity: Quantity;
  readonly reference: ExecutionReference;
  readonly actorId?: string;
  readonly process?: string;
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;

  private constructor(args: {
    readonly id: string;
    readonly grantId: GrantId;
    readonly claimId: ClaimId;
    readonly revision: number;
    readonly lineId: string;
    readonly kind: ResolutionLineKind;
    readonly effect: ResolutionEffect;
    readonly quantity: Quantity;
    readonly reference: ExecutionReference;
    readonly occurredAt: Date;
    readonly recordedAt: Date;
    readonly actorId: string | undefined;
    readonly process: string | undefined;
  }) {
    this.id = args.id;
    this.grantId = args.grantId;
    this.claimId = args.claimId;
    this.revision = args.revision;
    this.lineId = args.lineId;
    this.kind = args.kind;
    this.effect = args.effect;
    this.quantity = args.quantity;
    this.reference = args.reference;
    if (args.actorId !== undefined) {
      this.actorId = args.actorId;
    }
    if (args.process !== undefined) {
      this.process = args.process;
    }
    this.#occurredAt = args.occurredAt;
    this.#recordedAt = args.recordedAt;
    Object.freeze(this);
  }

  static create(props: WarrantyExecutionProps): WarrantyExecution {
    if (!isObject(props)) {
      throw ExecutionError.invalidExecution();
    }
    const id = ExecutionRules.requireId(props.id);
    const grantId = requireGrantId(props.grantId);
    const claimId = requireClaimId(props.claimId);
    const revision = ExecutionRules.requireRevision(props.revision);
    const lineId = ExecutionRules.requireLineId(props.lineId);
    const kind = ExecutionRules.parseKind(props.kind);
    const effect = ExecutionRules.resolveEffect(kind, props.effect);
    const quantity = ExecutionRules.requireQuantity(props.quantity);
    const reference = ExecutionReference.from(props.reference);
    ExecutionRules.assertReferenceContract(kind, reference);
    const occurredAt = ExecutionRules.parseOccurredAt(props.occurredAt);
    const recordedAt = ExecutionRules.parseRecordedAt(props.recordedAt);
    const actorId = ExecutionRules.optionalText(props.actorId, () =>
      ExecutionError.invalidActorId(),
    );
    const process = ExecutionRules.optionalText(props.process, () =>
      ExecutionError.invalidProcess(),
    );
    return new WarrantyExecution({
      id,
      grantId,
      claimId,
      revision,
      lineId,
      kind,
      effect,
      quantity,
      reference,
      occurredAt,
      recordedAt,
      actorId,
      process,
    });
  }

  static rehydrate(props: WarrantyExecutionProps): WarrantyExecution {
    return WarrantyExecution.create(props);
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  /** Instante efectivo para cobertura: la ejecucion cuenta cuando ocurrio y se registro. */
  get effectiveAt(): Date {
    return new Date(Math.max(this.#occurredAt.getTime(), this.#recordedAt.getTime()));
  }

  equals(other: WarrantyExecution): boolean {
    if (!(other instanceof WarrantyExecution)) return false;
    return (
      this.id === other.id &&
      this.grantId.equals(other.grantId) &&
      this.claimId.equals(other.claimId) &&
      this.revision === other.revision &&
      this.lineId === other.lineId &&
      this.kind === other.kind &&
      this.effect === other.effect &&
      this.quantity.equals(other.quantity) &&
      this.reference.equals(other.reference) &&
      this.#occurredAt.getTime() === other.#occurredAt.getTime() &&
      this.#recordedAt.getTime() === other.#recordedAt.getTime() &&
      this.actorId === other.actorId &&
      this.process === other.process
    );
  }
}

function requireGrantId(value: unknown): GrantId {
  if (!(value instanceof GrantId)) {
    throw ExecutionError.invalidGrantId();
  }
  return value;
}

function requireClaimId(value: unknown): ClaimId {
  if (!(value instanceof ClaimId)) {
    throw ExecutionError.invalidClaimId();
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
