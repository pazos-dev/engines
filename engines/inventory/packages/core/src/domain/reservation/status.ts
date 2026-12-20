/**
 * Vocabulario de estados de una reserva.
 *
 * Es un conjunto cerrado y no texto libre: una reserva esta en uno de estos estados, y quien la
 * guarda o la lista necesita una lista de valores sobre la que pueda cerrar un tipo.
 */
export const RESERVATION_STATUSES = Object.freeze([
  "active",
  "confirmed",
  "consumed",
  "released",
  "expired",
] as const);

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Toda reserva nace activa: el estado no viaja en el DTO de alta. */
export const RESERVATION_INITIAL_STATUS: ReservationStatus = "active";

/** Estados abiertos: la reserva sigue reteniendo existencia hasta cerrarse. */
export function isOpenReservationStatus(status: ReservationStatus): boolean {
  return status === "active" || status === "confirmed";
}

/**
 * Transiciones permitidas, por estado de origen.
 *
 * El camino va de `active` a `confirmed` o a un estado final, y de `confirmed` a un estado final;
 * nunca vuelve: una reserva consumida, liberada o vencida no esta activa otra vez, asi que los
 * estados finales no tienen salida. Lo permitido es dato y no una cadena de `if`, para que la regla
 * de la transicion y lo que se puede leer del vocabulario digan lo mismo.
 */
export const RESERVATION_TRANSITIONS: Record<ReservationStatus, readonly ReservationStatus[]> =
  Object.freeze({
    active: Object.freeze(["confirmed", "consumed", "released", "expired"] as const),
    confirmed: Object.freeze(["consumed", "released"] as const),
    consumed: Object.freeze([] as const),
    released: Object.freeze([] as const),
    expired: Object.freeze([] as const),
  });
