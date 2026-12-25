import type { GrantId } from "../shared/index.js";
import { TextRules } from "../shared/rules/text.js";
import { PolicyRules } from "../policies/index.js";
import type { PolicyStartsOn } from "../policies/index.js";
import { GrantError } from "./errors.js";
import { GrantRules } from "./rules.js";

export interface GrantActivationFactProps {
  readonly id: unknown;
  readonly grantId: unknown;
  readonly trigger: unknown;
  readonly startsAt?: unknown;
  readonly pendingReason?: unknown;
  readonly factKey: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
  readonly recordedAt: unknown;
}

/**
 * Hecho append-only de activacion de una garantia.
 * Si `startsAt` falta, el hecho queda pendiente con `pendingReason`; nunca inventa fecha.
 */
export class GrantActivationFact {
  readonly id: string;
  readonly grantId: GrantId;
  readonly trigger: PolicyStartsOn;
  readonly pendingReason?: string;
  readonly factKey: string;
  readonly actorId?: string;
  readonly reason?: string;
  readonly #startsAt: Date | undefined;
  readonly #recordedAt: Date;

  private constructor(args: {
    readonly id: string;
    readonly grantId: GrantId;
    readonly trigger: PolicyStartsOn;
    readonly startsAt: Date | undefined;
    readonly pendingReason: string | undefined;
    readonly factKey: string;
    readonly actorId: string | undefined;
    readonly reason: string | undefined;
    readonly recordedAt: Date;
  }) {
    this.id = args.id;
    this.grantId = args.grantId;
    this.trigger = args.trigger;
    if (args.pendingReason !== undefined) {
      this.pendingReason = args.pendingReason;
    }
    this.factKey = args.factKey;
    if (args.actorId !== undefined) {
      this.actorId = args.actorId;
    }
    if (args.reason !== undefined) {
      this.reason = args.reason;
    }
    this.#startsAt = args.startsAt;
    this.#recordedAt = args.recordedAt;
    Object.freeze(this);
  }

  static create(props: GrantActivationFactProps): GrantActivationFact {
    if (!isObject(props)) {
      throw GrantError.invalidLifecycle("grant activation fact props must be an object");
    }
    const id = requireId(props.id);
    const grantId = GrantRules.requireGrantId(props.grantId);
    const trigger = PolicyRules.parseStartsOn(props.trigger);
    const startsAt = GrantRules.optionalInstant(props.startsAt, () => GrantError.invalidStartsAt());
    const pendingReason = GrantRules.optionalPendingReason(props.pendingReason);
    if (startsAt === undefined) {
      if (pendingReason === undefined) {
        throw GrantError.pendingReasonRequired();
      }
    } else if (pendingReason !== undefined) {
      throw GrantError.invalidPendingReason(
        "pendingReason is only valid when the activation startsAt is unknown",
      );
    }
    const factKey = GrantRules.requireFactKey(props.factKey);
    const actorId = GrantRules.optionalText(props.actorId, () => GrantError.invalidActorId());
    const reason = GrantRules.optionalText(props.reason, () => GrantError.invalidReason());
    const recordedAt = GrantRules.parseRecordedAt(props.recordedAt);
    return new GrantActivationFact({
      id,
      grantId,
      trigger,
      startsAt,
      pendingReason,
      factKey,
      actorId,
      reason,
      recordedAt,
    });
  }

  get startsAt(): Date | undefined {
    return this.#startsAt === undefined ? undefined : new Date(this.#startsAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: GrantActivationFact): boolean {
    return other instanceof GrantActivationFact && this.id === other.id;
  }
}

export interface GrantDateCorrectionProps {
  readonly id: unknown;
  readonly grantId: unknown;
  readonly previousStartsAt?: unknown;
  readonly previousEndsAt?: unknown;
  readonly newStartsAt: unknown;
  readonly newEndsAt: unknown;
  readonly actorId: unknown;
  readonly reason: unknown;
  readonly factKey: unknown;
  readonly recordedAt: unknown;
}

/** Correccion auditada de fechas efectivas; conserva valores previos/nuevos y no toca el snapshot. */
export class GrantDateCorrection {
  readonly id: string;
  readonly grantId: GrantId;
  readonly actorId: string;
  readonly reason: string;
  readonly factKey: string;
  readonly #previousStartsAt: Date | undefined;
  readonly #previousEndsAt: Date | undefined;
  readonly #newStartsAt: Date;
  readonly #newEndsAt: Date;
  readonly #recordedAt: Date;

  private constructor(args: {
    readonly id: string;
    readonly grantId: GrantId;
    readonly previousStartsAt: Date | undefined;
    readonly previousEndsAt: Date | undefined;
    readonly newStartsAt: Date;
    readonly newEndsAt: Date;
    readonly actorId: string;
    readonly reason: string;
    readonly factKey: string;
    readonly recordedAt: Date;
  }) {
    this.id = args.id;
    this.grantId = args.grantId;
    this.actorId = args.actorId;
    this.reason = args.reason;
    this.factKey = args.factKey;
    this.#previousStartsAt = args.previousStartsAt;
    this.#previousEndsAt = args.previousEndsAt;
    this.#newStartsAt = args.newStartsAt;
    this.#newEndsAt = args.newEndsAt;
    this.#recordedAt = args.recordedAt;
    Object.freeze(this);
  }

  static create(props: GrantDateCorrectionProps): GrantDateCorrection {
    if (!isObject(props)) {
      throw GrantError.invalidLifecycle("grant date correction props must be an object");
    }
    const id = requireId(props.id);
    const grantId = GrantRules.requireGrantId(props.grantId);
    const previousStartsAt = GrantRules.optionalInstant(props.previousStartsAt, () =>
      GrantError.invalidStartsAt(),
    );
    const previousEndsAt = GrantRules.optionalInstant(props.previousEndsAt, () =>
      GrantError.invalidEndsAt(),
    );
    if ((previousStartsAt === undefined) !== (previousEndsAt === undefined)) {
      throw GrantError.invalidLifecycle(
        "date correction previous startsAt and endsAt must both be present or absent",
      );
    }
    if (
      previousStartsAt !== undefined &&
      previousEndsAt !== undefined &&
      previousEndsAt.getTime() <= previousStartsAt.getTime()
    ) {
      throw GrantError.invalidEndsAt("previous endsAt must be after previous startsAt");
    }
    const newStartsAt = GrantRules.requireInstant(props.newStartsAt, () =>
      GrantError.invalidStartsAt(),
    );
    const newEndsAt = GrantRules.requireInstant(props.newEndsAt, () => GrantError.invalidEndsAt());
    if (newEndsAt.getTime() <= newStartsAt.getTime()) {
      throw GrantError.invalidEndsAt("corrected endsAt must be after corrected startsAt");
    }
    const actorId = GrantRules.requireActorId(props.actorId);
    const reason = GrantRules.requireReason(props.reason);
    const factKey = GrantRules.requireFactKey(props.factKey);
    const recordedAt = GrantRules.parseRecordedAt(props.recordedAt);
    return new GrantDateCorrection({
      id,
      grantId,
      previousStartsAt,
      previousEndsAt,
      newStartsAt,
      newEndsAt,
      actorId,
      reason,
      factKey,
      recordedAt,
    });
  }

  get newStartsAt(): Date {
    return new Date(this.#newStartsAt.getTime());
  }

  get newEndsAt(): Date {
    return new Date(this.#newEndsAt.getTime());
  }

  get previousStartsAt(): Date | undefined {
    return this.#previousStartsAt === undefined
      ? undefined
      : new Date(this.#previousStartsAt.getTime());
  }

  get previousEndsAt(): Date | undefined {
    return this.#previousEndsAt === undefined
      ? undefined
      : new Date(this.#previousEndsAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: GrantDateCorrection): boolean {
    return other instanceof GrantDateCorrection && this.id === other.id;
  }
}

export interface GrantCancellationProps {
  readonly id: unknown;
  readonly grantId: unknown;
  readonly actorId: unknown;
  readonly reason: unknown;
  readonly factKey: unknown;
  readonly recordedAt: unknown;
}

/** Anulacion explicita y terminal de una garantia con actor y motivo auditados. */
export class GrantCancellation {
  readonly id: string;
  readonly grantId: GrantId;
  readonly actorId: string;
  readonly reason: string;
  readonly factKey: string;
  readonly #recordedAt: Date;

  private constructor(args: {
    readonly id: string;
    readonly grantId: GrantId;
    readonly actorId: string;
    readonly reason: string;
    readonly factKey: string;
    readonly recordedAt: Date;
  }) {
    this.id = args.id;
    this.grantId = args.grantId;
    this.actorId = args.actorId;
    this.reason = args.reason;
    this.factKey = args.factKey;
    this.#recordedAt = args.recordedAt;
    Object.freeze(this);
  }

  static create(props: GrantCancellationProps): GrantCancellation {
    if (!isObject(props)) {
      throw GrantError.invalidLifecycle("grant cancellation props must be an object");
    }
    const id = requireId(props.id);
    const grantId = GrantRules.requireGrantId(props.grantId);
    const actorId = GrantRules.requireActorId(props.actorId);
    const reason = GrantRules.requireReason(props.reason);
    const factKey = GrantRules.requireFactKey(props.factKey);
    const recordedAt = GrantRules.parseRecordedAt(props.recordedAt);
    return new GrantCancellation({ id, grantId, actorId, reason, factKey, recordedAt });
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: GrantCancellation): boolean {
    return other instanceof GrantCancellation && this.id === other.id;
  }
}

/** Conjunto de hechos append-only que determinan la vigencia de una garantia. */
export interface GrantLifecycle {
  readonly activations: readonly GrantActivationFact[];
  readonly dateCorrections: readonly GrantDateCorrection[];
  readonly cancellation: GrantCancellation | null;
}

function requireId(value: unknown): string {
  if (!TextRules.isNonEmptyText(value)) {
    throw GrantError.invalidLifecycle("grant lifecycle fact id must be a non-empty string");
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
