import { Decimal } from "@pazos-dev/money";
import type { ClaimId, CoverageReservation } from "../../domain/index.js";

/**
 * Compromiso de cobertura desde `at`: cuenta reservas activas en el instante por su intervalo
 * efectivo y, de forma conservadora, reservas creadas despues de `at` que no fueron liberadas en o
 * antes de `at` (una reserva nueva aprobada en `at` sigue vigente y puede solaparlas).
 */
export function sumCapacityReservations(
  reservations: readonly CoverageReservation[],
  at: Date,
  excludeClaimId?: ClaimId,
): Decimal {
  let total = Decimal.fromDecimal("0");
  for (const reservation of reservations) {
    if (excludeClaimId !== undefined && reservation.claimId.equals(excludeClaimId)) continue;
    if (!reservationCountsForCapacityAt(reservation, at)) continue;
    total = total.add(Decimal.fromDecimal(reservation.quantity.toDecimal()));
  }
  return total;
}

export function reservationCountsForCapacityAt(
  reservation: CoverageReservation,
  at: Date,
): boolean {
  const atMs = at.getTime();
  if (reservation.isActiveAt(at)) return true;
  const releasedAt = reservation.releasedAt;
  return (
    reservation.createdAt.getTime() > atMs &&
    (releasedAt === undefined || releasedAt.getTime() > atMs)
  );
}

export function hasCommittedReservationAt(
  reservations: readonly CoverageReservation[],
  at: Date,
): boolean {
  return reservations.some((reservation) => reservationCountsForCapacityAt(reservation, at));
}

export function subtractFloorZero(anchored: Decimal, other: Decimal): Decimal {
  const difference = anchored.subtract(other);
  const zero = Decimal.fromDecimal("0");
  return difference.compare(zero) < 0 ? zero : difference;
}
