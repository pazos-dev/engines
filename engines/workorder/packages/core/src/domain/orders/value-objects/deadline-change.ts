import type { HoldPeriod } from "../../lines/index.js";
import { InstantRules } from "../../shared/rules/instant.js";
import { TextRules } from "../../shared/rules/text.js";
import type { RescheduleDto } from "../dto.js";
import { OrderError } from "../errors.js";
import { OrderRules } from "../rules.js";

/** Reprogramacion del plazo (S33): que se prometia, que se promete, por que y cuanto se esperaba. */
export class DeadlineChange {
  readonly reason: string;
  readonly actorId: string;
  /** Milisegundos con alguna linea en espera hasta la reprogramacion. */
  readonly waitedMs: number;
  readonly #previousPromisedAt: Date;
  readonly #promisedAt: Date;
  readonly #at: Date;

  constructor(
    dto: RescheduleDto,
    previousPromisedAt: Date,
    openedAt: Date,
    holds: readonly HoldPeriod[],
    /** Solo al reconstruir: las esperas posteriores ya no permiten volver a calcularlo. */
    storedWaitedMs?: number,
  ) {
    const invalid = () => OrderError.invalidInstant();
    // Copia: al reconstruir, la fecha llega de quien guardo la orden.
    this.#previousPromisedAt = InstantRules.requireInstant(previousPromisedAt, invalid);
    this.#promisedAt = InstantRules.requireInstant(dto.promisedAt, invalid);
    this.#at = InstantRules.requireInstant(dto.at, invalid);
    this.reason = TextRules.requireText(dto.reason, () => OrderError.reasonRequired());
    this.actorId = TextRules.requireText(dto.actorId, () => OrderError.invalidActor());
    if (this.#at < openedAt) {
      throw invalid();
    }
    if (this.#promisedAt < openedAt) {
      throw OrderError.promisedBeforeOpening();
    }
    if (
      storedWaitedMs !== undefined &&
      !(Number.isSafeInteger(storedWaitedMs) && storedWaitedMs >= 0)
    ) {
      throw invalid();
    }
    this.waitedMs = storedWaitedMs ?? OrderRules.waitedOnHoldMs(holds, this.#at.getTime());
    Object.freeze(this);
  }

  get previousPromisedAt(): Date {
    return new Date(this.#previousPromisedAt.getTime());
  }

  get promisedAt(): Date {
    return new Date(this.#promisedAt.getTime());
  }

  get at(): Date {
    return new Date(this.#at.getTime());
  }
}
