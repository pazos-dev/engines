import type { Membership } from "../../domain/membership/index.js";
import type { CompanyId } from "../../domain/shared/index.js";
import { MembershipManagementError } from "./errors.js";
import { SeatRules } from "./seat-rules.js";
import type { MembershipRepository, PendingInvitationReader, SeatLimitReader } from "./ports.js";

/**
 * El cuadro de cupo de una compania en el momento de la mutacion.
 *
 * Trae las membresias porque el caso de uso las necesita igual: preguntar quien ya esta y contar
 * asientos son la misma lectura, y hacerla dos veces seria dos oportunidades de leer estados
 * distintos.
 */
export interface CompanySeats {
  readonly maxUsers: number;
  readonly occupied: number;
  readonly memberships: readonly Membership[];
}

/**
 * Leer el cupo y los asientos ocupados **adentro** del bloqueo de la compania (D16, D19, D26, L11).
 *
 * El orden de las tres lecturas es la decision, no un detalle de implementacion:
 *
 * 1. `SeatLimitReader.maxUsers`, que es el numero que vale porque el bloqueo ya esta tomado. Si se
 *    leyera antes, un plan que se reduce en el medio dejaria entrar a alguien que ya no entra.
 * 2. Las membresias de la compania.
 * 3. Las invitaciones pendientes, contadas por su puerto.
 *
 * El cupo efectivo es la suma de las membresias que ocupan asiento —activas **y** suspendidas
 * (S20/D26)— mas las invitaciones pendientes, que reservan lugar desde que se emiten (S15/D19).
 * Revocar o vencer una invitacion libera el lugar; aceptar no, porque convierte la reserva en la
 * membresia del que acepta (D25).
 *
 * No filtra por estado de la compania: suspender una compania no cambia su cupo, y quien decide si se
 * puede operar en ella es el caso de uso que corresponda.
 */
export async function readCompanySeats(
  seats: SeatLimitReader,
  memberships: MembershipRepository,
  invitations: PendingInvitationReader,
  companyId: CompanyId,
  now: Date,
): Promise<CompanySeats> {
  const maxUsers = await seats.maxUsers(companyId);
  const known = await memberships.listByCompany(companyId);
  const pendingInvitations = await invitations.countPendingByCompany(companyId, now);
  const occupiedSeats = known.filter((membership) => membership.occupiesSeat).length;

  return {
    maxUsers,
    occupied: occupiedSeats + pendingInvitations,
    memberships: known,
  };
}

/**
 * Exigir un asiento libre.
 *
 * Se rechaza cuando los asientos ocupados **igualan** el limite: con `maxUsers = 3` y 3 ocupados no
 * entra nadie, que es el borde que la prueba fija. Un `maxUsers` de cero no es un caso especial: la
 * compania no tiene lugar para nadie y el mismo error lo dice.
 */
export function requireAvailableSeat(seats: CompanySeats): void {
  if (!SeatRules.hasRoomForAnother(seats)) {
    throw MembershipManagementError.seatLimitReached(seats.maxUsers);
  }
}
