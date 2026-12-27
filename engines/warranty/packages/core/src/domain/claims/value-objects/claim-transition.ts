import { ClaimError } from "../errors.js";
import { ClaimRules } from "../rules.js";
import type { ClaimStatus } from "../rules.js";
import { ClaimExternalAuthorization } from "./external-authorization.js";

export interface ClaimTransitionProps {
  readonly previousStatus: unknown;
  readonly newStatus: unknown;
  readonly at: unknown;
  readonly actorId: unknown;
  readonly reason?: unknown;
  readonly externalAuthorization?: unknown;
}

/** Entrada inmutable del historial append-only de transiciones de un reclamo. */
export class ClaimTransition {
  readonly previousStatus: ClaimStatus;
  readonly newStatus: ClaimStatus;
  readonly actorId: string;
  readonly reason?: string;
  readonly externalAuthorization?: ClaimExternalAuthorization;
  readonly #at: Date;

  private constructor(args: {
    readonly previousStatus: ClaimStatus;
    readonly newStatus: ClaimStatus;
    readonly at: Date;
    readonly actorId: string;
    readonly reason: string | undefined;
    readonly externalAuthorization: ClaimExternalAuthorization | undefined;
  }) {
    this.previousStatus = args.previousStatus;
    this.newStatus = args.newStatus;
    this.#at = args.at;
    this.actorId = args.actorId;
    if (args.reason !== undefined) {
      this.reason = args.reason;
    }
    if (args.externalAuthorization !== undefined) {
      this.externalAuthorization = args.externalAuthorization;
    }
    Object.freeze(this);
  }

  static create(props: ClaimTransitionProps): ClaimTransition {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw ClaimError.invalidHistory("claim transition props must be an object");
    }
    const previousStatus = ClaimRules.parseStatus(props.previousStatus);
    const newStatus = ClaimRules.parseStatus(props.newStatus);
    if (previousStatus === newStatus) {
      throw ClaimError.invalidTransition(previousStatus, newStatus);
    }
    const at = ClaimRules.parseTransitionAt(props.at);
    const actorId = ClaimRules.requireActorId(props.actorId);
    const reason = ClaimRules.optionalText(props.reason, () => ClaimError.invalidReason());
    const externalAuthorization =
      props.externalAuthorization === undefined || props.externalAuthorization === null
        ? undefined
        : ClaimExternalAuthorization.from(props.externalAuthorization);
    return new ClaimTransition({
      previousStatus,
      newStatus,
      at,
      actorId,
      reason,
      externalAuthorization,
    });
  }

  static from(value: unknown): ClaimTransition {
    if (value instanceof ClaimTransition) {
      return value;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw ClaimError.invalidHistory("claim transition must be an object");
    }
    const candidate = value as Record<string, unknown>;
    return ClaimTransition.create({
      previousStatus: candidate.previousStatus,
      newStatus: candidate.newStatus,
      at: candidate.at,
      actorId: candidate.actorId,
      reason: candidate.reason,
      externalAuthorization: candidate.externalAuthorization,
    });
  }

  get at(): Date {
    return new Date(this.#at.getTime());
  }

  equals(other: ClaimTransition): boolean {
    return (
      other instanceof ClaimTransition &&
      this.previousStatus === other.previousStatus &&
      this.newStatus === other.newStatus &&
      this.#at.getTime() === other.#at.getTime() &&
      this.actorId === other.actorId &&
      this.reason === other.reason &&
      sameAuthorization(this.externalAuthorization, other.externalAuthorization)
    );
  }
}

function sameAuthorization(
  left: ClaimExternalAuthorization | undefined,
  right: ClaimExternalAuthorization | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.equals(right);
}
