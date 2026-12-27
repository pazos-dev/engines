import { Decimal } from "@pazos-dev/money";
import type { CoverageReservation, GrantId, WarrantyExecution } from "../../domain/index.js";

const ZERO = Decimal.fromDecimal("0");

/** Un hecho de ejecucion cuenta en `at` solo si su instante efectivo ya llego. */
export function executionKnownAt(execution: WarrantyExecution, at: Date): boolean {
  return execution.effectiveAt.getTime() <= at.getTime();
}

/** Suma de cantidades terminadas por ejecuciones `terminate` efectivas y conocidas en `at`. */
export function sumTerminatedForGrantAt(
  grantId: GrantId,
  executions: readonly WarrantyExecution[],
  at: Date,
): Decimal {
  let total = ZERO;
  for (const execution of executions) {
    if (!execution.grantId.equals(grantId)) continue;
    if (execution.effect !== "terminate") continue;
    if (!executionKnownAt(execution, at)) continue;
    total = total.add(Decimal.fromDecimal(execution.quantity.toDecimal()));
  }
  return total;
}

/** Suma de cantidades transferidas por ejecuciones `replacement` efectivas en `at`. */
export function sumTransferredForGrantAt(
  grantId: GrantId,
  executions: readonly WarrantyExecution[],
  at: Date,
): Decimal {
  let total = ZERO;
  for (const execution of executions) {
    if (!execution.grantId.equals(grantId)) continue;
    if (execution.effect !== "transfer") continue;
    if (!executionKnownAt(execution, at)) continue;
    total = total.add(Decimal.fromDecimal(execution.quantity.toDecimal()));
  }
  return total;
}

/**
 * Cantidad ejecutada de una reserva concreta por claim/lineId estable entre revisiones: cuenta
 * ejecuciones efectivas en `at` menos la linea base absoluta ya atribuida a compromisos
 * anteriores al crear la reserva, acotada a la cantidad de la reserva.
 */
export function executedForReservationAt(
  reservation: CoverageReservation,
  executions: readonly WarrantyExecution[],
  at: Date,
): Decimal {
  let effective = ZERO;
  const atMs = at.getTime();
  for (const execution of executions) {
    if (!execution.grantId.equals(reservation.grantId)) continue;
    if (!execution.claimId.equals(reservation.claimId)) continue;
    if (execution.lineId !== reservation.lineId) continue;
    if (execution.effectiveAt.getTime() > atMs) continue;
    effective = effective.add(Decimal.fromDecimal(execution.quantity.toDecimal()));
  }
  const consumed = effective.subtract(Decimal.fromDecimal(reservation.executedBaseline));
  if (consumed.compare(ZERO) <= 0) return ZERO;
  const quantity = Decimal.fromDecimal(reservation.quantity.toDecimal());
  return consumed.compare(quantity) > 0 ? quantity : consumed;
}

/** Reserva pendiente real: cantidad de la reserva menos lo ya ejecutado, nunca negativa. */
export function outstandingReservationQuantityAt(
  reservation: CoverageReservation,
  executions: readonly WarrantyExecution[],
  at: Date,
): Decimal {
  const remaining = Decimal.fromDecimal(reservation.quantity.toDecimal()).subtract(
    executedForReservationAt(reservation, executions, at),
  );
  return remaining.compare(ZERO) < 0 ? ZERO : remaining;
}

/** Suma de reservas activas en `at` descontando lo ya ejecutado de cada linea estable. */
export function sumOutstandingReservationsAt(
  reservations: readonly CoverageReservation[],
  executions: readonly WarrantyExecution[],
  at: Date,
): Decimal {
  let total = ZERO;
  for (const reservation of reservations) {
    if (!reservation.isActiveAt(at)) continue;
    total = total.add(outstandingReservationQuantityAt(reservation, executions, at));
  }
  return total;
}

export function subtractDecimalFloorZero(base: Decimal, ...parts: readonly Decimal[]): Decimal {
  let remaining = base;
  for (const part of parts) {
    remaining = remaining.subtract(part);
  }
  return remaining.compare(ZERO) < 0 ? ZERO : remaining;
}
