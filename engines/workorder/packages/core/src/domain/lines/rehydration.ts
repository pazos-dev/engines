/** Reconstruye el estado guardado de una linea sin relajar ninguna de sus invariantes. */
import { Decimal } from "@pazos-dev/money";
import { MaterialFact } from "../materials/material-fact.js";
import { OrderError } from "../orders/errors.js";
import type { StoredLineDto, StoredMaterialDto } from "../orders/rehydration-dto.js";
import { TextRules } from "../shared/rules/text.js";
import type { HoldPeriod } from "./dto.js";
import type { Line, LineState } from "./line.js";
import { LINE_STATUSES, LineRules } from "./rules.js";

const invalid = (detail: string) => OrderError.invalidStoredState(detail);

/** `born` ya valido la identidad y el alcance; aca se suma lo que el ciclo de vida acumulo. */
export function restoredLineState(born: Line, stored: StoredLineDto): LineState {
  const { status, revision, reason, heldFrom } = stored;
  if (!LINE_STATUSES.includes(status)) throw invalid("unknown line status");
  if (!Number.isSafeInteger(revision) || revision < 1) throw invalid("line revision");
  if ((status === "on_hold" || status === "cancelled") !== (reason !== undefined)) {
    throw invalid("only a held or cancelled line has a reason");
  }
  const resumable = heldFrom === "authorized" || heldFrom === "in_progress";
  if (status === "on_hold" ? !resumable : heldFrom !== undefined) {
    throw invalid("only a held line remembers where it came from");
  }
  const executedQuantity = Decimal.fromDecimal(stored.executedQuantity);
  const reached = executedQuantity.compare(born.quantity);
  if (executedQuantity.coefficient < 0n || reached > 0 || (status === "done" && reached < 0)) {
    throw invalid("executed quantity against the target");
  }
  // rehydrate admite las devoluciones guardadas sin referencia.
  const unpublishedFacts = stored.unpublishedFacts.map((fact) => MaterialFact.rehydrate(fact));
  if (unpublishedFacts.some((fact) => !fact.lineId.equals(born.id))) {
    throw invalid("a material fact of another line");
  }
  return {
    ...born,
    status,
    revision,
    reason: reason === undefined ? undefined : LineRules.requireReason(reason),
    heldFrom,
    holds: restoredHolds(stored.holds, status === "on_hold"),
    executedQuantity,
    consumption: restoredConsumption(stored.consumption),
    unpublishedFacts: Object.freeze(unpublishedFacts),
  };
}

/** Esperas en orden y sin solaparse; solo la ultima de una linea en espera queda abierta. */
function restoredHolds(
  holds: StoredLineDto["holds"],
  held: boolean,
): readonly Readonly<HoldPeriod>[] {
  let previous = -Infinity;
  const restored = holds.map(({ from, to }, index) => {
    const open = held && index === holds.length - 1;
    const ordered = Number.isFinite(from) && from >= previous;
    if (!ordered || (to === undefined) !== open || (to !== undefined && !(to >= from))) {
      throw invalid("hold periods");
    }
    previous = to ?? from;
    return Object.freeze({ from, to });
  });
  if (held && restored.length === 0) throw invalid("a held line without an open hold");
  return Object.freeze(restored);
}

/** El consumo neto puede haber vuelto a cero, pero nunca ser negativo. */
function restoredConsumption(entries: readonly StoredMaterialDto[]) {
  const text = (value: string) => TextRules.requireText(value, () => invalid("consumption"));
  return Object.freeze(
    entries.map((entry) => {
      const quantity = Decimal.fromDecimal(entry.quantity);
      if (quantity.coefficient < 0n) throw invalid("negative net consumption");
      return Object.freeze({
        materialRef: text(entry.materialRef),
        unit: text(entry.unit),
        quantity,
      });
    }),
  );
}
