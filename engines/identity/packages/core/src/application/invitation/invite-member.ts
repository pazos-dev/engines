import { Invitation } from "../../domain/invitation/index.js";
import {
  CompanyId,
  Email,
  INVITATION_TTL_MS,
  InvitationId,
  RoleId,
} from "../../domain/shared/index.js";
import { requireAvailableSeat, readCompanySeats } from "../company/index.js";
import type {
  CompanyRoleReader,
  CompanyUnitOfWork,
  MembershipRepository,
  PendingInvitationReader,
  SeatLimitReader,
} from "../company/index.js";
import { requireCompanyRoles } from "../company/role-lookup.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdentityEvent, IdGenerator, TokenGenerator } from "../shared/index.js";
import type { InvitationRepository } from "./ports.js";

/** Lo que pide el host: a que correo se invita y con que roles entra al aceptar. */
export interface InviteMemberInput {
  readonly companyId: string;
  readonly email: string;
  /** Los roles que recibe la membresia al aceptar (S19, D27). El motor no agrega ninguno (D23). */
  readonly roleIds: readonly string[];
}

/**
 * La invitacion emitida y el secreto que el host tiene que mandar.
 *
 * El token crudo viaja **una sola vez** y no se persiste (D19, D32): el core no manda correos, asi
 * que el unico camino para que el invitado reciba el enlace es que el host lo transporte. El objeto
 * envuelve la entidad para que los eventos de T13 (`MemberInvited`) entren sin cambiar la firma.
 */
export interface InviteMemberResult {
  readonly invitation: Invitation;
  readonly token: string;
  /**
   * `MemberInvited`, sin el token y **sin el correo**: el correo es un dato personal y el token es el
   * secreto que abre la membresia, y los dos viajan en la entrada y en el campo `token`, que es donde
   * el host los necesita (D32, D36).
   */
  readonly events: readonly IdentityEvent[];
}

/**
 * Invitar a una compania existente (S5, S15, D16, D19, D40).
 *
 * Es la mutacion que **reserva** un asiento, asi que obedece D16 al pie de la letra:
 *
 * 1. La forma de la entrada se valida antes de tomar el bloqueo: serializar contra una compania para
 *    despues rechazar un correo mal formado es trabajo de mas.
 * 2. Se abre la unidad de trabajo bloqueada por la compania (`runLocked`). Contar afuera —aunque sea
 *    adentro de una transaccion— deja que dos invitaciones simultaneas lean el mismo numero y entren
 *    las dos.
 * 3. Adentro se valida que cada rol pedido exista en la compania (S17, D35), con la misma regla del
 *    alta directa (S5), antes de reservar asientos o emitir un token.
 * 4. Se lee `maxUsers` y recien despues se cuentan los asientos: activas + suspendidas +
 *    invitaciones pendientes y vigentes en `now` (S7, D19, D26). La reserva de la que se esta emitiendo
 *    todavia no esta en el conteo, que es lo correcto: el asiento que esta invitacion va a ocupar es el
 *    que se esta preguntando si existe.
 * 5. Recien entonces se emite el token, se arma la `Invitation` con `INVITATION_TTL_MS` y se escribe.
 *    El dominio recibe el **hash**; el crudo se devuelve al host y no se guarda en ningun lado.
 *
 * Lo que **no** hace, a proposito:
 *
 * - No manda el correo: D32, el transporte es del host.
 * - No resuelve el correo invitado ni busca al usuario. D40 lo resuelve **al aceptar**: si la persona
 *   ya existe, la invitacion le creara una membresia; si no, se creara el usuario sin verificar.
 * - No decide si quien invita tiene permiso: eso es `require` de T11, y el actor lo resuelve el host.
 * - No rechaza un correo que ya es miembro de la compania. Su membresia ya ocupa su asiento y la
 *   aceptacion lo rechazara con `MembershipAlreadyExistsError`; reservar un lugar para quien no puede
 *   entrar lo libera revocando, que es la operacion que existe para eso.
 */
export class InviteMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    roles: CompanyRoleReader,
    seats: SeatLimitReader,
    pendingInvitations: PendingInvitationReader,
    invitations: InvitationRepository,
    unitOfWork: CompanyUnitOfWork,
    tokens: TokenGenerator,
    ids: IdGenerator,
    clock: Clock,
    input: InviteMemberInput,
  ): Promise<InviteMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const email = new Email(input.email);
    const roleIds = input.roleIds.map((roleId) => new RoleId(roleId));

    return unitOfWork.runLocked(companyId, async () => {
      const now = clock.now();
      await requireCompanyRoles(roles, companyId, roleIds);
      const usage = await readCompanySeats(seats, memberships, pendingInvitations, companyId, now);

      requireAvailableSeat(usage);

      const issued = await tokens.issue();
      const invitation = new Invitation({
        id: new InvitationId(ids.newId()),
        companyId,
        email,
        roleIds,
        expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        tokenHash: issued.tokenHash,
      });

      await invitations.insert(invitation);

      return {
        invitation,
        token: issued.token,
        events: IdentityEvents.of(
          IdentityEvents.memberInvited({
            companyId: invitation.companyId.value,
            invitationId: invitation.id.value,
            roleIds: invitation.roleIds.map((roleId) => roleId.value),
            expiresAt: invitation.expiresAt.getTime(),
            occurredAt: now.getTime(),
          }),
        ),
      };
    });
  }
}
