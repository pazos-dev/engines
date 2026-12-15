import { Invitation } from "../../domain/invitation/index.js";
import type { InvitationView } from "../../domain/invitation/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import {
  CompanyId,
  Email,
  INVITATION_TTL_MS,
  InvitationId,
  RoleId,
} from "../../domain/shared/index.js";
import { requireAvailableSeat, readCompanySeats } from "../company/index.js";
import type {
  CompanyRepository,
  CompanyRoleReader,
  CompanyUnitOfWork,
  MembershipRepository,
  PendingInvitationReader,
  SeatLimitReader,
  SeatUsageQueries,
} from "../company/index.js";
import { requireActiveCompany } from "../company/company-guard.js";
import { CompanyManagementError } from "../company/index.js";
import type { UserRepository } from "../identity/ports.js";
import { requireCompanyRoles, requireInvitableRoles } from "../company/role-lookup.js";
import type { ActorContextPorts, ActorContextProps } from "../authorization/actor-context.js";
import { actorReferenceOf, resolveActorContext } from "../authorization/actor-context.js";
import { ActorContextError, RoleManagementError } from "../authorization/errors.js";
import type { CompanyPermissionRepository } from "../authorization/ports.js";
import { IDEMPOTENCY_TTL_MS, IdempotencyError } from "../idempotency/index.js";
import type { IdempotencyStore } from "../idempotency/index.js";
import { runIdempotent } from "../idempotency/run-idempotent.js";
import { safeText } from "../idempotency/safe-result.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type {
  AuditWriter,
  Clock,
  IdentityEvent,
  IdGenerator,
  TokenGenerator,
} from "../shared/index.js";
import { InvitationManagementError } from "./errors.js";
import type { InvitationRepository } from "./ports.js";

/** Lo que pide el host: a que correo se invita y con que roles entra al aceptar (A2). */
export interface InviteMemberInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: una invitacion no entrega el gobierno (A3, S9). */
  readonly ownerRoleId: string;
  readonly email: string;
  /** Los roles que recibe la membresia al aceptar (S19, D27). El motor no agrega ninguno (D23). */
  readonly roleIds: readonly string[];
  /** Quien invita: se resuelve y se verifica adentro del bloqueo (A2). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
  /** Clave opcional del host para que un reintento devuelva la misma invitacion (D43, S7). */
  readonly idempotencyKey?: string | undefined;
}

/**
 * La invitacion emitida y el secreto que el host tiene que mandar.
 *
 * El token crudo viaja **una sola vez** y no se persiste (D19, D32): el core no manda correos, asi
 * que el unico camino para que el invitado reciba el enlace es que el host lo transporte. El objeto
 * envuelve la entidad para que los eventos de T13 (`MemberInvited`) entren sin cambiar la firma.
 */
export interface InviteMemberResult {
  readonly invitation: InvitationView;
  /** El token crudo solo sale la primera vez; un replay de idempotencia no lo vuelve a exponer. */
  readonly token: string | null;
  /**
   * `MemberInvited`, sin el token y **sin el correo**: el correo es un dato personal y el token es el
   * secreto que abre la membresia, y los dos viajan en la entrada y en el campo `token`, que es donde
   * el host los necesita (D32, D36).
   */
  readonly events: readonly IdentityEvent[];
  /** Presente solo cuando la respuesta vino de una clave de idempotencia ya guardada. */
  readonly replayed?: true | undefined;
}

/**
 * Invitar a una compania existente (S5, S15, A2, A3, D16, D19, D40).
 *
 * Es la mutacion que **reserva** un asiento, asi que obedece D16 al pie de la letra:
 *
 * 1. La forma de la entrada se valida antes de tomar el bloqueo: serializar contra una compania para
 *    despues rechazar un correo mal formado es trabajo de mas.
 * 2. Se abre la unidad de trabajo bloqueada por la compania (`runLocked`). Contar afuera —aunque sea
 *    adentro de una transaccion— deja que dos invitaciones simultaneas lean el mismo numero y entren
 *    las dos.
 * 3. Adentro se resuelve el actor (A2) y se valida que cada rol pedido exista en la compania (S17,
 *    D35), con la misma regla del alta directa (S5), antes de reservar asientos o emitir un token.
 * 4. **A2/A3/D23**: el actor no invita con roles que no alcanza. Las claves de cada rol tienen que
 *    estar dentro de las suyas, y el rol `owner` no se invita nunca: el invitado todavia no es nadie en
 *    la compania y su aceptacion no pasa por ninguna regla del ownership —ni la transferencia ni el
 *    ultimo owner activo—, asi que el gobierno se entrega sobre una membresia que existe (T11 persiste
 *    quien invito; hasta entonces la respuesta segura es que no).
 * 5. Se lee `maxUsers` y recien despues se cuentan los asientos con los puertos de conteo: membresias
 *    activas y suspendidas + invitaciones pendientes y vigentes en `now` (S7, D19, D26, A9), sin
 *    hidratar la coleccion de membresias. La reserva de la que se esta emitiendo todavia no esta en el
 *    conteo, que es lo correcto: el asiento que esta invitacion va a ocupar es el que se esta
 *    preguntando si existe.
 * 6. Recien entonces se emite el token, se arma la `Invitation` con `INVITATION_TTL_MS` y se escribe.
 *    El dominio recibe el **hash**; el crudo se devuelve al host y no se guarda en ningun lado.
 *
 * Lo que **no** hace, a proposito:
 *
 * - No manda el correo: D32, el transporte es del host.
 * - No resuelve el correo invitado ni busca al usuario. D40 lo resuelve **al aceptar**: si la persona
 *   ya existe, la invitacion le creara una membresia; si no, se creara el usuario sin verificar.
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
    seatUsage: SeatUsageQueries,
    pendingInvitations: PendingInvitationReader,
    invitations: InvitationRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    companies: CompanyRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    tokens: TokenGenerator,
    ids: IdGenerator,
    clock: Clock,
    input: InviteMemberInput,
    audit?: AuditWriter,
    idempotencyStore?: IdempotencyStore,
  ): Promise<InviteMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const email = new Email(input.email);
    const roleIds = input.roleIds.map((roleId) => new RoleId(roleId));
    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        const actorReference = actorReferenceOf(input.actor, companyId);
        const now = clock.now();

        return runIdempotent<InviteMemberResult>(
          {
            key: input.idempotencyKey,
            operation: "inviteMember",
            actorId: actorReference.userId.value,
            companyId: companyId.value,
            request: {
              companyId: companyId.value,
              ownerRoleId: ownerRoleId.value,
              email: email.value,
              roleIds: roleIds.map((roleId) => roleId.value),
              actorUserId: actorReference.userId.value,
              actorMembershipId: actorReference.membershipId.value,
            },
            now,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
            store: idempotencyStore,
          },
          async () => {
            await requireActiveCompany(companies, companyId);
            const actor = await resolveActorContext(ports, input.actor, companyId);
            actorUserId = actor.userId.value;
            const granted = await requireCompanyRoles(roles, companyId, roleIds);

            requireInvitableRoles(granted, actor, ownerRoleId);

            const pending = await invitations.findPendingByEmail(companyId, email);

            if (pending.some((known) => !known.isExpiredAt(now))) {
              throw InvitationManagementError.duplicatePending(companyId);
            }

            const usage = await readCompanySeats(
              seats,
              seatUsage,
              pendingInvitations,
              companyId,
              now,
            );

            requireAvailableSeat(usage);

            for (const expired of pending) {
              await invitations.update(expired.expire(now));
            }

            const issued = await tokens.issue();
            const invitation = new Invitation({
              id: new InvitationId(ids.newId()),
              companyId,
              email,
              roleIds,
              expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
              tokenHash: issued.tokenHash,
              invitedByUserId: actor.userId,
            });

            await invitations.insert(invitation);

            await audit?.record(
              AuditEntry.accepted({
                action: "member.invited",
                resourceType: "invitation",
                resourceId: invitation.id.value,
                occurredAt: now.getTime(),
                actorUserId,
                companyId: companyId.value,
                changes: [
                  {
                    field: "roleIds",
                    from: "",
                    to: invitation.roleIds.map((roleId) => roleId.value).join(","),
                  },
                ],
                correlationId: input.correlationId,
              }),
            );

            return {
              safe: { invitationId: invitation.id.value, companyId: companyId.value },
              result: {
                invitation: invitation.toView(),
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
              },
            };
          },
          async (stored) => {
            const storedCompanyId = new CompanyId(safeText(stored, "companyId"));
            const invitation = await invitations.findById(
              storedCompanyId,
              new InvitationId(safeText(stored, "invitationId")),
            );

            if (invitation === null) {
              throw IdempotencyError.replayUnavailable("inviteMember");
            }

            return { invitation: invitation.toView(), token: null, events: [], replayed: true };
          },
        );
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof RoleManagementError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "member.invited",
            resourceType: "invitation",
            resourceId: "pending",
            occurredAt: clock.now().getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
