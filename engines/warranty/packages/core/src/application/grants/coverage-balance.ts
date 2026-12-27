import { Decimal } from "@pazos-dev/money";
import type { CoverageReservation, GrantId, WarrantyExecution } from "../../domain/index.js";

const ZERO = Decimal.fromDecimal("0");

/** Un hecho de ejecucion cuenta en `at` solo si ocurrio y se registro hasta ese instante. */
export function executionKnownAt(execution: WarrantyExecution, at: Date): boolean {
  const atMs = at.getTime();
  return execution.occurredAt.getTime() <= atMs && execution.recordedAt.getTime() <= atMs;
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

/** Cantidad ejecutada de una reserva concreta (revision + linea) conocida/efectiva en `at`. */
export function executedForReservationAt(
  reservation: CoverageReservation,
  executions: readonly WarrantyExecution[],
  at: Date,
): Decimal {
  let total = ZERO;
  for (const execution of executions) {
    if (!execution.grantId.equals(reservation.grantId)) continue;
    if (!execution.claimId.equals(reservation.claimId)) continue;
    if (execution.revision !== reservation.revision) continue;
    if (execution.lineId !== reservation.lineId) continue;
    if (!executionKnownAt(execution, at)) continue;
    total = total.add(Decimal.fromDecimal(execution.quantity.toDecimal()));
  }
  return total;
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

/** Suma de reservas activas en `at` descontando lo ya ejecutado de cada linea/revision. */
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
