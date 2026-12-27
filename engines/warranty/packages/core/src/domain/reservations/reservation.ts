import { ClaimId, GrantId } from "../shared/index.js";
import type { Quantity } from "../shared/index.js";
import { CoverageError } from "./errors.js";
import { CoverageReservationRules } from "./rules.js";
import type { ReservationStatus } from "./rules.js";

export interface CoverageReservationProps {
  readonly grantId: unknown;
  readonly claimId: unknown;
  readonly revision: unknown;
  readonly lineId: unknown;
  readonly quantity: unknown;
  readonly executedBaseline?: unknown;
  readonly status?: unknown;
  readonly createdAt: unknown;
  readonly releasedAt?: unknown;
  readonly releasedActorId?: unknown;
  readonly releaseReason?: unknown;
}

/**
 * Reserva de cobertura de una linea efectiva de resolucion.
 * Guarda historia: solo una reserva activa puede liberarse con actor, motivo e instante;
 * una reserva esta activa en `at` cuando `createdAt <= at` y `releasedAt` es nulo o posterior.
 */
export class CoverageReservation {
  readonly grantId: GrantId;
  readonly claimId: ClaimId;
  readonly revision: number;
  readonly lineId: string;
  readonly quantity: Quantity;
  readonly executedBaseline: string;
  readonly status: ReservationStatus;
  readonly #createdAt: Date;
  readonly #releasedAt: Date | undefined;
  readonly releasedActorId?: string;
  readonly releaseReason?: string;

  private constructor(args: {
    readonly grantId: GrantId;
    readonly claimId: ClaimId;
    readonly revision: number;
    readonly lineId: string;
    readonly quantity: Quantity;
    readonly executedBaseline: string;
    readonly status: ReservationStatus;
    readonly createdAt: Date;
    readonly releasedAt: Date | undefined;
    readonly releasedActorId: string | undefined;
    readonly releaseReason: string | undefined;
  }) {
    this.grantId = args.grantId;
    this.claimId = args.claimId;
    this.revision = args.revision;
    this.lineId = args.lineId;
    this.quantity = args.quantity;
    this.executedBaseline = args.executedBaseline;
    this.status = args.status;
    this.#createdAt = args.createdAt;
    this.#releasedAt = args.releasedAt;
    if (args.releasedActorId !== undefined) {
      this.releasedActorId = args.releasedActorId;
    }
    if (args.releaseReason !== undefined) {
      this.releaseReason = args.releaseReason;
    }
    Object.freeze(this);
  }

  static create(props: CoverageReservationProps): CoverageReservation {
    if (!isObject(props)) {
      throw CoverageError.invalidReservation();
    }
    const grantId = requireGrantId(props.grantId);
    const claimId = requireClaimId(props.claimId);
    const revision = CoverageReservationRules.requireRevision(props.revision);
    const lineId = CoverageReservationRules.requireLineId(props.lineId);
    const quantity = CoverageReservationRules.requireQuantity(props.quantity);
    const executedBaseline = CoverageReservationRules.parseExecutedBaseline(props.executedBaseline);
    const status =
      props.status === undefined || props.status === null
        ? "active"
        : CoverageReservationRules.parseStatus(props.status);
    const createdAt = CoverageReservationRules.parseCreatedAt(props.createdAt);
    const releasedAt = CoverageReservationRules.optionalReleasedAt(props.releasedAt);
    if (releasedAt !== undefined && releasedAt.getTime() < createdAt.getTime()) {
      throw CoverageError.invalidReleaseTime();
    }
    const releasedActorId = optionalText(props.releasedActorId, () =>
      CoverageError.invalidActorId(),
    );
    const releaseReason = optionalText(props.releaseReason, () => CoverageError.invalidReason());
    if (status === "active") {
      if (
        releasedAt !== undefined ||
        releasedActorId !== undefined ||
        releaseReason !== undefined
      ) {
        throw CoverageError.invalidAuditState(
          "active reservation cannot carry release audit fields",
        );
      }
    } else if (
      releasedAt === undefined ||
      releasedActorId === undefined ||
      releaseReason === undefined
    ) {
      throw CoverageError.invalidAuditState(
        "released or consumed reservation requires release audit fields",
      );
    }
    return new CoverageReservation({
      grantId,
      claimId,
      revision,
      lineId,
      quantity,
      executedBaseline,
      status,
      createdAt,
      releasedAt,
      releasedActorId,
      releaseReason,
    });
  }

  static rehydrate(props: CoverageReservationProps): CoverageReservation {
    return CoverageReservation.create(props);
  }

  get createdAt(): Date {
    return new Date(this.#createdAt.getTime());
  }

  get releasedAt(): Date | undefined {
    return this.#releasedAt === undefined ? undefined : new Date(this.#releasedAt.getTime());
  }

  isActiveAt(at: Date): boolean {
    const atMs = CoverageReservationRules.parseAt(at).getTime();
    if (this.#createdAt.getTime() > atMs) return false;
    if (this.#releasedAt === undefined) return true;
    return this.#releasedAt.getTime() > atMs;
  }

  release(actorIdInput: unknown, reasonInput: unknown, atInput: unknown): CoverageReservation {
    return this.finalize("released", actorIdInput, reasonInput, atInput);
  }

  consume(actorIdInput: unknown, reasonInput: unknown, atInput: unknown): CoverageReservation {
    return this.finalize("consumed", actorIdInput, reasonInput, atInput);
  }

  private finalize(
    status: "released" | "consumed",
    actorIdInput: unknown,
    reasonInput: unknown,
    atInput: unknown,
  ): CoverageReservation {
    if (this.status !== "active") {
      throw status === "released"
        ? CoverageError.releaseNotAllowed(this.status)
        : CoverageError.consumeNotAllowed(this.status);
    }
    const actorId = CoverageReservationRules.requireActorId(actorIdInput);
    const reason = CoverageReservationRules.requireReason(reasonInput);
    const releasedAt = CoverageReservationRules.optionalReleasedAt(
      atInput === undefined || atInput === null ? undefined : atInput,
    );
    if (releasedAt === undefined) {
      throw CoverageError.invalidReleasedAt();
    }
    if (releasedAt.getTime() < this.#createdAt.getTime()) {
      throw CoverageError.invalidReleaseTime();
    }
    return CoverageReservation.create({
      grantId: this.grantId,
      claimId: this.claimId,
      revision: this.revision,
      lineId: this.lineId,
      quantity: this.quantity,
      executedBaseline: this.executedBaseline,
      status,
      createdAt: this.#createdAt,
      releasedAt,
      releasedActorId: actorId,
      releaseReason: reason,
    });
  }

  equals(other: CoverageReservation): boolean {
    if (!(other instanceof CoverageReservation)) return false;
    return (
      this.grantId.equals(other.grantId) &&
      this.claimId.equals(other.claimId) &&
      this.revision === other.revision &&
      this.lineId === other.lineId &&
      this.quantity.equals(other.quantity) &&
      this.executedBaseline === other.executedBaseline &&
      this.status === other.status &&
      this.#createdAt.getTime() === other.#createdAt.getTime() &&
      (this.#releasedAt?.getTime() ?? null) === (other.#releasedAt?.getTime() ?? null) &&
      this.releasedActorId === other.releasedActorId &&
      this.releaseReason === other.releaseReason
    );
  }
}

function requireGrantId(value: unknown): GrantId {
  if (!(value instanceof GrantId)) {
    throw CoverageError.invalidGrantId();
  }
  return value;
}

function requireClaimId(value: unknown): ClaimId {
  if (!(value instanceof ClaimId)) {
    throw CoverageError.invalidClaimId();
  }
  return value;
}

function optionalText(value: unknown, invalid: () => CoverageError): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalid();
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
