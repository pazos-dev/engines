import { ClosedPeriodId, InstantRules } from "../../shared/index.js";
import { ClosedPeriodError } from "./errors.js";

export interface ClosedPeriodProps {
  readonly id: unknown;
  readonly startsAt: unknown;
  readonly endsAt: unknown;
  readonly closedAt: unknown;
}

/** Periodo cerrado inmutable; la ventana [startsAt, endsAt) es exclusiva en el limite final. */
export class ClosedPeriod {
  readonly id: ClosedPeriodId;
  readonly #startsAt: Date;
  readonly #endsAt: Date;
  readonly #closedAt: Date;

  private constructor(id: ClosedPeriodId, startsAt: Date, endsAt: Date, closedAt: Date) {
    this.id = id;
    this.#startsAt = startsAt;
    this.#endsAt = endsAt;
    this.#closedAt = closedAt;
    Object.freeze(this);
  }

  static create(props: ClosedPeriodProps): ClosedPeriod {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw ClosedPeriodError.invalidClosedPeriod();
    }
    if (!(props.id instanceof ClosedPeriodId)) {
      throw ClosedPeriodError.invalidClosedPeriod("closed period id must be a ClosedPeriodId");
    }
    const startsAt = InstantRules.parseInstant(props.startsAt, () =>
      ClosedPeriodError.invalidStartsAt(),
    );
    const endsAt = InstantRules.parseInstant(props.endsAt, () => ClosedPeriodError.invalidEndsAt());
    const closedAt = InstantRules.parseInstant(props.closedAt, () =>
      ClosedPeriodError.invalidClosedAt(),
    );
    if (startsAt.getTime() >= endsAt.getTime()) {
      throw ClosedPeriodError.invalidWindow();
    }
    return new ClosedPeriod(props.id, startsAt, endsAt, closedAt);
  }

  get startsAt(): Date {
    return new Date(this.#startsAt.getTime());
  }

  get endsAt(): Date {
    return new Date(this.#endsAt.getTime());
  }

  get closedAt(): Date {
    return new Date(this.#closedAt.getTime());
  }

  contains(instant: unknown): boolean {
    const point = InstantRules.parseInstant(instant, () => ClosedPeriodError.invalidInstant());
    const time = point.getTime();
    return time >= this.#startsAt.getTime() && time < this.#endsAt.getTime();
  }

  equals(other: ClosedPeriod): boolean {
    return other instanceof ClosedPeriod && this.id.equals(other.id);
  }
}
