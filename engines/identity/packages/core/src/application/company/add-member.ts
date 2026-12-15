import { Membership, OwnershipError } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, MembershipId, RoleId, UserId } from "../../domain/shared/index.js";
import type { ActorContextPorts, ActorContextProps } from "../authorization/actor-context.js";
import { resolveActorContext } from "../authorization/actor-context.js";
import { ActorContextError, RoleManagementError } from "../authorization/errors.js";
import type { CompanyPermissionRepository } from "../authorization/ports.js";
import type { UserRepository } from "../identity/ports.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent, IdGenerator } from "../shared/index.js";
import { requireActiveCompany } from "./company-guard.js";
import { CompanyManagementError, MembershipManagementError } from "./errors.js";
import type {
  CompanyRepository,
  CompanyRoleReader,
  CompanyUnitOfWork,
  MembershipExistenceReader,
  MembershipRepository,
  PendingInvitationReader,
  SeatLimitReader,
  SeatUsageQueries,
} from "./ports.js";
import { requireCompanyRoles, requireGrantableRoles } from "./role-lookup.js";
import { readCompanySeats, requireAvailableSeat } from "./seat-usage.js";

/** Lo que pide el host para sumar a alguien a una compania que ya existe (A2). */
export interface AddMemberInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: entregarlo no se decide con claves (A3). */
  readonly ownerRoleId: string;
  /** El usuario, ya resuelto y guardado por el host: el motor no crea usuarios desde aca. */
  readonly userId: string;
  /** Los roles con los que entra. El motor no agrega ninguno por su cuenta (D17, D23). */
  readonly roleIds: readonly string[];
  /** Quien da el alta: se resuelve y se verifica adentro del bloqueo (A2). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/**
 * La membresia que quedo guardada.
 *
 * Objeto propio y no la entidad suelta para que los eventos de T13 (`MemberJoined`) entren sin cambiar
 * la firma del caso de uso ni la de quien lo llama.
 */
export interface AddMemberResult {
  readonly membership: Membership;
  /** `MemberJoined`, armado recien despues de que el asiento existio de verdad (D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Sumar un miembro a una compania (S2, S15, S10, A2, A3).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Es la mutacion que **si** consume cupo, asi que es la que obedece D16 al pie de la letra:
 *
 * 1. Se abre la unidad de trabajo bloqueada por la compania (`runLocked`). A partir de ahi el adaptador
 *    tiene `SELECT ... FOR NO KEY UPDATE` sobre la fila de `company` (T22) y dos altas simultaneas se
 *    serializan; la fuerza compatible con el `FOR KEY SHARE` de las FK de auditoria evita el 40P01.
 *    Contar antes del bloqueo —aunque sea adentro de una transaccion— deja que las dos lean el mismo
 *    numero y entren las dos: ese es exactamente el bug que D16 existe para evitar.
 * 2. Adentro se resuelve el actor (A2): sin contexto, con una membresia inactiva o con un contexto de
 *    otra compania, el alta no empieza. El host conserva su guard HTTP, pero esto ya no depende de el.
 * 3. Se valida que cada rol pedido exista en la compania (S17, D35) y que el actor pueda entregarlo:
 *    las claves de cada rol tienen que estar dentro de las suyas (D23) y el rol `owner` exige ser owner
 *    activo (A3). Dar de alta con un rol que el actor no alcanza es la escalada por la puerta del alta.
 * 4. Se lee `maxUsers` y recien despues se cuentan los asientos con los puertos de conteo: membresias
 *    activas y suspendidas + invitaciones pendientes (D19, D26, A9).
 * 5. Se rechaza al usuario que ya tiene membresia en la compania, sin distinguir estado: el unico de
 *    D35 tampoco distingue. La pregunta se contesta con el puerto de existencia, sin hidratar la
 *    membresia completa.
 * 6. Se rechaza el alta si no queda asiento, con un error con nombre que dice el limite.
 * 7. Recien entonces se escribe, y se escribe una membresia `active` con los roles que el host mando.
 *
 * Lo que **no** hace: no crea el usuario ni resuelve el plan. El correo, el usuario y el rol son del
 * host.
 */
export class AddMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    membershipExistence: MembershipExistenceReader,
    roles: CompanyRoleReader,
    seats: SeatLimitReader,
    seatUsage: SeatUsageQueries,
    invitations: PendingInvitationReader,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    companies: CompanyRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    ids: IdGenerator,
    clock: Clock,
    input: AddMemberInput,
    audit?: AuditWriter,
  ): Promise<AddMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const userId = new UserId(input.userId);

    // La forma de la entrada se valida antes de tomar el bloqueo: no tiene sentido serializar contra
    // una compania para despues rechazar un rol mal formado.
    const membership = new Membership({
      id: new MembershipId(ids.newId()),
      companyId,
      userId,
      status: "active",
      roleIds: input.roleIds.map((roleId) => new RoleId(roleId)),
    });
    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;
        const granted = await requireCompanyRoles(roles, companyId, membership.roleIds);

        requireGrantableRoles(granted, actor, ownerRoleId);

        if (membership.hasRole(ownerRoleId)) {
          const targetUser = await users.findById(userId);

          if (targetUser === null || !targetUser.isActive) {
            throw OwnershipError.transferTargetNotActive();
          }
        }

        const now = clock.now();
        const usage = await readCompanySeats(seats, seatUsage, invitations, companyId, now);

        if (await membershipExistence.existsByCompanyAndUser(companyId, userId)) {
          throw MembershipManagementError.alreadyMember(companyId, userId);
        }

        requireAvailableSeat(usage);
        const insertion = await memberships.insert(membership);
        if (insertion.status === "alreadyExists") {
          throw MembershipManagementError.alreadyMember(companyId, userId);
        }

        await audit?.record(
          AuditEntry.accepted({
            action: "member.joined",
            resourceType: "membership",
            resourceId: membership.id.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return {
          membership,
          events: IdentityEvents.of(
            IdentityEvents.memberJoined({
              companyId: membership.companyId.value,
              membershipId: membership.id.value,
              userId: membership.userId.value,
              occurredAt: now.getTime(),
            }),
          ),
        };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof OwnershipError ||
        error instanceof RoleManagementError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "member.joined",
            resourceType: "membership",
            resourceId: membership.id.value,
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
