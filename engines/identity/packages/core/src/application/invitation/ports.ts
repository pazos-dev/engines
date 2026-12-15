import type { Invitation } from "../../domain/invitation/index.js";
import type { CompanyId, Email, InvitationId } from "../../domain/shared/index.js";

/**
 * Lectura y escritura de invitaciones (S5, S15, D19).
 *
 * `findById` es la lectura de las operaciones que el host pide por identificador —reenviar y
 * revocar— y pide la compania porque los ids no son globales: la invitacion de otro inquilino con el
 * mismo id no existe (D35, L15). Sin fila responde `null`, que la capa de aplicacion nombra con su
 * propio error.
 *
 * `findByTokenHash` es el camino de la aceptacion: llega el token crudo del enlace, el caso de uso lo
 * hashea con `TokenGenerator` y busca por ese hash. Devuelve la fila **tal como esta** —pendiente,
 * aceptada, revocada o vencida— porque quien decide si todavia sirve es el agregado: filtrar aca por
 * `pending` convertiria un vencimiento en "no existe" y el invitado recibiria un mensaje falso. El
 * token crudo no llega nunca aca, asi que una base filtrada no entrega enlaces usables.
 *
 * `insert` guarda una invitacion recien emitida, con su asiento reservado en el mismo acto (S15).
 *
 * `update` reemplaza una invitacion **ya guardada** con el mismo `id`: aceptar y revocar devuelven
 * una invitacion nueva y la fila es la misma. Reenviar, en cambio, no toca la fila que se reemplaza
 * por una nueva: revoca la vieja y emite otra, que es lo que deja historia de cuantas veces se
 * reenvio.
 *
 * El conteo de pendientes **no** vive aca: `PendingInvitationReader` ya es el puerto angosto que pide
 * un numero para el cupo, y un segundo camino para la misma pregunta seria dos lecturas distintas del
 * mismo limite (D19, L11).
 */
export interface InvitationRepository {
  findById(companyId: CompanyId, invitationId: InvitationId): Promise<Invitation | null>;

  findByTokenHash(tokenHash: string): Promise<Invitation | null>;

  /**
   * Las invitaciones en estado `pending` de la compania para ese correo normalizado, vencidas
   * incluidas. El caso de uso distingue las vigentes (duplicado) de las vencidas que se cierran
   * antes de emitir el reemplazo (S9, T11).
   */
  findPendingByEmail(companyId: CompanyId, email: Email): Promise<readonly Invitation[]>;

  insert(invitation: Invitation): Promise<void>;

  update(invitation: Invitation): Promise<void>;
}
