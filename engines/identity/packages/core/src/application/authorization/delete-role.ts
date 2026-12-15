import type { Role } from "../../domain/role/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, RoleId } from "../../domain/shared/index.js";
import type {
  CompanyRepository,
  CompanyUnitOfWork,
  MembershipRepository,
} from "../company/index.js";
import type { UserRepository } from "../identity/ports.js";
import { requireActiveCompany } from "../company/company-guard.js";
import { CompanyManagementError } from "../company/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock } from "../shared/index.js";
import type { ActorContextPorts, ActorContextProps } from "./actor-context.js";
import { resolveActorContext } from "./actor-context.js";
import { ActorContextError, RoleManagementError } from "./errors.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleGrantRules } from "./role-grant-rules.js";
import { requireCompanyRole } from "./role-reads.js";

/** La baja de un rol propio de la compania (S13, S16, A2, A3, D20). */
export interface DeleteRoleInput {
  readonly companyId: string;
  readonly roleId: string;
  /** El rol `owner` de la compania, por id: el gobierno no se borra desde el CRUD de roles (A3). */
  readonly ownerRoleId: string;
  /** Quien borra: se resuelve y se verifica adentro del bloqueo (A2). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/**
 * El rol que se borro.
 *
 * Se devuelve la instancia —y no `void`— para que el evento de T13 (`RoleDeleted`) tenga nombre y
 * compania sin volver a leer una fila que ya no existe.
 */
export interface DeleteRoleResult {
  readonly role: Role;
}

/**
 * Borrar un rol propio (S13, S16, A2, A3, D20, D23).
 *
 * Tres negativas antes del borrado, y despues el borrado:
 *
 * 1. **D20/S16**: el veredicto lo da el agregado con `Role.assertCanBeDeleted(memberCount)` —un rol de
 *    sistema no se borra y un rol en uso pide reasignar primero—. El caso de uso aporta lo unico que el
 *    agregado no puede saber: cuantos miembros lo usan, por `countMembers`.
 * 2. **A3**: el rol `owner` no se borra ni aunque la marca de sistema no este puesta. Borrarlo dejaria
 *    la compania sin el rol que sostiene el gobierno.
 * 3. **A2/D23**: el actor tiene que estar activo en esta compania y el rol tiene que estar dentro de su
 *    conjunto de claves. Borrar un rol que no se alcanza es disponer de los privilegios de otro —quien
 *    lo tenia asignado pierde el acceso por una decision que su conjunto no autorizaba—.
 *
 * **Riesgo anotado para T14**: el conteo y el borrado son dos viajes, y una asignacion concurrente
 * entre los dos dejaria borrar un rol en uso. El adaptador tiene que colapsarlos —`DELETE` con la
 * condicion de que no exista `membership_role`, contado bajo el mismo bloqueo de compania— y la clave
 * foranea compuesta de D35 es la ultima red: el `DELETE` falla si quedo una fila. El trabajo corre
 * adentro de `runLocked(companyId)` (S2) por la misma razon.
 */
export class DeleteRole {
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
    input: DeleteRoleInput,
    audit?: AuditWriter,
  ): Promise<DeleteRoleResult> {
    const companyId = new CompanyId(input.companyId);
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
        const memberCount = await roles.countMembers(companyId, roleId);

        role.assertCanBeDeleted(memberCount);

        if (RoleGrantRules.isOwnershipRole(roleId, ownerRoleId)) {
          throw RoleManagementError.ownershipRoleNotDeletable(role.name);
        }

        if (!RoleGrantRules.isWithinActorPermissions(role.permissionKeys, actor.permissions)) {
          throw RoleManagementError.escalationDenied(role.name);
        }

        await roles.delete(companyId, roleId);
        await audit?.record(
          AuditEntry.accepted({
            action: "role.deleted",
            resourceType: "role",
            resourceId: role.id.value,
            occurredAt: clock.now().getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return { role };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof RoleManagementError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "role.deleted",
            resourceType: "role",
            resourceId: roleId.value,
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
