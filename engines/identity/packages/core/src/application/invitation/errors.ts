import type { CompanyId, InvitationId, UserId } from "../../domain/shared/index.js";
import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores de los casos de uso de invitaciones (T12).
 *
 * Solo tiene los desenlaces que no existen en otro lado. El cupo lleno sale con
 * `MembershipManagementError.seatLimitReached`, que es el mismo error que ve quien sumar un miembro
 * (S10, S15): que invitar y sumar compartan nombre es lo que le permite al host responder una sola
 * cosa cuando la compania no tiene lugar.
 *
 * Los desenlaces del agregado tampoco se reescriben aca: aceptar una invitacion vencida, revocar una
 * ya revocada o reenviar una vencida salen con `InvitationError`, que es el error del dominio y el que
 * dice cual regla se rompio (D8, D30).
 *
 * Ningun mensaje lleva el token ni su hash (AGENTS.md, D19): un secreto bearer no se escribe donde
 * puede terminar en un log.
 */
export class InvitationManagementError extends ApplicationError {
  /**
   * La compania no tiene una invitacion con ese id.
   *
   * Se nombra en vez de devolver `null` porque revocar o reenviar algo que no esta no es un exito
   * silencioso. El id y la compania si aparecen: son datos que el host ya tiene.
   */
  static unknownInvitation(
    companyId: CompanyId,
    invitationId: InvitationId,
  ): InvitationManagementError {
    return new InvitationManagementError(
      `company ${companyId.value} has no invitation with the id ${invitationId.value}`,
      "InvitationNotFoundError",
    );
  }

  /**
   * El token presentado no corresponde a ninguna invitacion.
   *
   * Un unico error para "no existe" y para cualquier forma que no llegue a un hash guardado: el
   * portador del enlace solo puede hacer una cosa —pedir otro— y distinguir los casos le contaria a
   * quien prueba tokens cuales existen. No repite el token.
   */
  static unknownToken(): InvitationManagementError {
    return new InvitationManagementError(
      "the invitation token does not match any invitation",
      "InvitationTokenNotFoundError",
    );
  }

  /**
   * La compania ya tiene una invitacion pendiente y vigente para ese correo (S9, T11).
   *
   * Se rechaza el alta antes de emitir otro token: dos enlaces vivos para el mismo correo duplican
   * la reserva de asiento y abren dos caminos de aceptacion para la misma persona. No repite el
   * correo en el mensaje; el host ya lo tiene en la entrada.
   */
  static duplicatePending(companyId: CompanyId): InvitationManagementError {
    return new InvitationManagementError(
      `company ${companyId.value} already has a pending invitation for that email`,
      "InvitationAlreadyPendingError",
    );
  }

  /**
   * El usuario que emitio la invitacion ya no puede sostenerla al aceptar (S9, T11).
   *
   * Sin una membresia activa en la compania no hay permisos vigentes contra los que revalidar los
   * roles prometidos, asi que la aceptacion se rechaza en vez de conceder a ciegas.
   */
  static inviterNotEligible(
    companyId: CompanyId,
    inviterUserId: UserId,
  ): InvitationManagementError {
    return new InvitationManagementError(
      `the inviter user ${inviterUserId.value} no longer has an active membership in company ${companyId.value}`,
      "InvitationInviterNotEligibleError",
    );
  }

  /**
   * El correo de la invitacion pertenece a una cuenta suspendida o eliminada (S9, T11, D40).
   *
   * El token prueba control del correo, pero no convierte a una cuenta inactiva en una activa ni
   * deja que una invitacion la resucite: se rechaza con su nombre sin tocar la cuenta.
   */
  static recipientNotActive(userId: UserId, status: string): InvitationManagementError {
    return new InvitationManagementError(
      `the existing user ${userId.value} with the invited email is ${status} and cannot accept invitations`,
      "InvitationRecipientNotActiveError",
    );
  }
}
