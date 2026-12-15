import { OwnershipError, type Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type {
  CompanyRepository,
  CompanyUnitOfWork,
  MembershipRepository,
} from "../company/index.js";
import type { UserRepository } from "../identity/ports.js";
import { requireActiveCompany } from "../company/company-guard.js";
import { CompanyManagementError } from "../company/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { ActorContextPorts, ActorContextProps } from "./actor-context.js";
import { resolveActorContext } from "./actor-context.js";
import { ActorContextError, RoleManagementError } from "./errors.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleGrantRules } from "./role-grant-rules.js";
import { requireCompanyRole } from "./role-reads.js";

/** La asignacion: a que membresia, que rol y quien la pide (A2, A3, D23, D27). */
export interface AssignRoleInput {
  readonly companyId: string;
  readonly membershipId: string;
  readonly roleId: string;
  /** El rol `owner` de la compania, por id y nunca por nombre (A3, D23). */
  readonly ownerRoleId: string;
  /** Quien asigna: se resuelve y se verifica adentro del bloqueo (A2). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La membresia como quedo guardada, con el rol nuevo. */
export interface AssignRoleResult {
  readonly membership: Membership;
  /** `RoleAssigned`, armado despues de la guarda anti-escalada: negar no deja evento (D23, D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Asignar un rol a una membresia (S19, D23, D27).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * La guarda anti-escalada es la razon de existir de este caso de uso: sin ella un admin se asigna el
 * rol `owner` y la compania cambia de dueno en un paso. D23 la fija sobre **conjuntos de claves de
 * permiso** —nunca el nombre ni el id del rol— y `RoleGrantRules.isWithinActorPermissions` es esa
 * decision: el rol tiene que estar entero dentro del conjunto efectivo de un actor con membresia
 * activa (S18).
 *
 * A3 agrega la segunda guarda: entregar el rol `owner` no se decide con claves. Un admin que alcanzara
 * todas las claves —porque su rol las tiene— seguiria sin poder nombrar un dueno nuevo; solo un owner
 * activo lo hace, y eso sale de su membresia, no de su conjunto de permisos.
 *
 * El actor se resuelve **adentro** de `runLocked` (A2): sus permisos y su membresia se leen cuando la
 * escritura ocurre, asi que una membresia suspendida un instante antes no alcanza para asignar nada. La
 * asignacion se serializa con el mismo bloqueo de compania de D24 que `RevokeRole`, porque las dos
 * lecturas-escrituras de los roles de una membresia perderian una de las dos escrituras sin el.
 */
export class AssignRole {
  private constructor() {}

  static async execute(
    roles: RoleRepository,
    memberships: MembershipRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    companies: CompanyRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: AssignRoleInput,
    audit?: AuditWriter,
  ): Promise<AssignRoleResult> {
    const companyId = new CompanyId(input.companyId);
    const membershipId = new MembershipId(input.membershipId);
    const roleId = new RoleId(input.roleId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;
        const role = await requireCompanyRole(roles, companyId, roleId);

        if (!RoleGrantRules.isWithinActorPermissions(role.permissionKeys, actor.permissions)) {
          throw RoleManagementError.escalationDenied(role.name);
        }

        if (
          RoleGrantRules.isOwnershipRole(roleId, ownerRoleId) &&
          !actor.canGovernOwners(ownerRoleId)
        ) {
          throw RoleManagementError.ownershipGrantRequiresOwner(role.name);
        }

        const membership = await memberships.findById(companyId, membershipId);

        if (membership === null) {
          throw RoleManagementError.unknownMembership(companyId, membershipId);
        }

        if (RoleGrantRules.isOwnershipRole(roleId, ownerRoleId)) {
          const targetUser = await users.findById(membership.userId);

          if (targetUser === null || !targetUser.isActive) {
            throw OwnershipError.transferTargetNotActive();
          }
        }

        // `assignRole` no duplica: la membresia normaliza sus ids al construirse (S19).
        const next = membership.assignRole(roleId);

        await memberships.update(next);
        const now = clock.now();

        await audit?.record(
          AuditEntry.accepted({
            action: "role.assigned",
            resourceType: "membership",
            resourceId: next.id.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: next.companyId.value,
            changes: [{ field: "roleId", to: roleId.value }],
            correlationId: input.correlationId,
          }),
        );

        return {
          membership: next,
          events: IdentityEvents.of(
            IdentityEvents.roleAssigned({
              companyId: next.companyId.value,
              membershipId: next.id.value,
              roleId: roleId.value,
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
            action: "role.assigned",
            resourceType: "membership",
            resourceId: membershipId.value,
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
