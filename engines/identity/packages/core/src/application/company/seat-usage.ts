import type { CompanyId } from "../../domain/shared/index.js";
import { MembershipManagementError } from "./errors.js";
import { SeatRules } from "./seat-rules.js";
import type { PendingInvitationReader, SeatLimitReader, SeatUsageQueries } from "./ports.js";

/**
 * El cuadro de cupo de una compania en el momento de la mutacion.
 *
 * Solo lleva los dos numeros que la regla necesita: hidratar las membresias para contarlas en memoria
 * era la lectura que S10 elimina. Quien necesite la coleccion completa (los invariantes del owner)
 * la pide por su lado, porque esa regla si necesita las filas.
 */
export interface CompanySeats {
  readonly maxUsers: number;
  readonly occupied: number;
}

/**
 * Leer el cupo y los asientos ocupados **adentro** del bloqueo de la compania (D16, D19, D26, A9).
 *
 * El orden de las tres lecturas es la decision, no un detalle de implementacion:
 *
 * 1. `SeatLimitReader.maxUsers`, que es el numero que vale porque el bloqueo ya esta tomado. Si se
 *    leyera antes, un plan que se reduce en el medio dejaria entrar a alguien que ya no entra. Los
 *    cambios de plan del host tienen que leer y escribir el limite bajo el mismo bloqueo de la fila de
 *    `company` (ver `CompanyUnitOfWork`); este caso de uso hace su parte tomandolo antes de leer.
 * 2. `SeatUsageQueries.countOccupied`, el `COUNT` de membresias activas y suspendidas en la base.
 * 3. `PendingInvitationReader.countPendingByCompany`, el `COUNT` de invitaciones pendientes y vigentes.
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
  usage: SeatUsageQueries,
  invitations: PendingInvitationReader,
  companyId: CompanyId,
  now: Date,
): Promise<CompanySeats> {
  const maxUsers = await seats.maxUsers(companyId);
  const occupiedMemberships = await usage.countOccupied(companyId);
  const pendingInvitations = await invitations.countPendingByCompany(companyId, now);

  return {
    maxUsers,
    occupied: occupiedMemberships + pendingInvitations,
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
