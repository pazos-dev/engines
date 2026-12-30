import { InstantRules } from "../../shared/index.js";
import { MovementChronologyError } from "./errors.js";

/** Regla pura de cronologia: DV2 rechaza fechas retroactivas sin recalculo historico. */
export class MovementChronologyRules {
  private constructor() {}

  static assertNotRetroactive(lastOccurredAt: unknown, occurredAt: unknown): void {
    const occurred = InstantRules.parseInstant(occurredAt, () =>
      MovementChronologyError.invalidInstant(),
    );
    if (lastOccurredAt === undefined || lastOccurredAt === null) {
      return;
    }
    const last = InstantRules.parseInstant(lastOccurredAt, () =>
      MovementChronologyError.invalidInstant(),
    );
    if (occurred.getTime() < last.getTime()) {
      throw MovementChronologyError.retroactive();
    }
  }
}
