import { PermissionCatalogError } from "../../domain/permission/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { Role } from "../../domain/role/index.js";
import { CompanyId, RoleId } from "../../domain/shared/index.js";
import type {
  CompanyRepository,
  CompanyUnitOfWork,
  MembershipRepository,
} from "../company/index.js";
import type { UserRepository } from "../identity/ports.js";
import { requireActiveCompany } from "../company/company-guard.js";
import { CompanyManagementError } from "../company/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditChange, AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { ActorContextPorts, ActorContextProps } from "./actor-context.js";
import { resolveActorContext } from "./actor-context.js";
import { ActorContextError, RoleManagementError } from "./errors.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleAuthoringRules } from "./role-authoring-rules.js";
import { RoleGrantRules } from "./role-grant-rules.js";
import { requireCompanyRole } from "./role-reads.js";

/** La edicion de un rol: el rol, el actor que la pide y el estado al que queda (S13, A2, D17, D23). */
export interface UpdateRolePermissionsInput {
  readonly companyId: string;
  readonly roleId: string;
  /** El rol `owner` de la compania, por id: su conjunto no se reescribe desde el inquilino (A3). */
  readonly ownerRoleId: string;
  /** Quien edita: se resuelve y se verifica adentro del bloqueo (A2). */
  readonly actor: ActorContextProps;
  /**
   * El nombre nuevo. Ausente conserva el que el rol tiene; presente pero invalido (`null` incluido) lo
   * rechaza el agregado (L13). El unico por compania de D35 y el adaptador son los que deciden si el
   * nombre nuevo se repite (T14).
   */
  readonly name?: string;
  /** Las claves nuevas del rol, completas. Ausente conserva las actuales (S18); `[]` explicito limpia. */
  readonly permissionKeys?: readonly string[];
  readonly correlationId?: string | undefined;
}

/** El rol como quedo guardado. */
export interface UpdateRolePermissionsResult {
  readonly role: Role;
  /** `RolePermissionsChanged` con las claves **nuevas**, que son el cambio (D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Reescribir el nombre y las claves de un rol propio (S13, A2, A3, D17, D23).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Cuatro negativas, en este orden, y cada una con su nombre:
 *
 * 1. **D17**: un rol de sistema no se edita. Ni el nombre ni las claves. Es la mitad que evita que un
 *    admin reescriba el rol `owner` y se conceda lo que la guarda anti-escalada le niega.
 * 2. **A3**: el rol `owner` tampoco se edita cuando la marca de sistema no esta puesta. Su conjunto es
 *    la plantilla que el host sembro: cambiarlo es cambiar el alcance del gobierno sin pasar por las
 *    reglas del ownership, ni siquiera para el owner.
 * 3. **D17**: cada clave nueva tiene que estar en el catalogo. El error es el del catalogo y nombra la
 *    clave; nada se escribe a medias.
 * 4. **D23**: el conjunto de claves del rol de hoy **y** el de despues tienen que estar dentro del
 *    conjunto efectivo del actor. Sin esto, un admin se auto-promueve escribiendo las claves en su
 *    propio rol, sin asignar nada y sin pasar por ningun otro control.
 *
 * El actor se resuelve **adentro** de `runLocked(companyId)` (A2, S2): la guarda se evalua con la
 * compania bloqueada y con los permisos de hoy, no con los que el host resolvio antes de la request.
 */
export class UpdateRolePermissions {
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
    input: UpdateRolePermissionsInput,
    audit?: AuditWriter,
  ): Promise<UpdateRolePermissionsResult> {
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

        if (!RoleAuthoringRules.isTenantEditable(role)) {
          throw RoleManagementError.systemRoleNotEditable(role.name);
        }

        if (RoleGrantRules.isOwnershipRole(roleId, ownerRoleId)) {
          throw RoleManagementError.ownershipRoleNotEditable(role.name);
        }

        // La forma primero (L13): el agregado valida la lista y el nombre nuevo, y normaliza las claves.
        const retitled =
          input.name === undefined
            ? role
            : new Role({
                id: role.id,
                companyId: role.companyId,
                name: input.name,
                isSystem: role.isSystem,
                permissionKeys: role.permissionKeys,
              });
        const permissionKeys =
          input.permissionKeys === undefined ? role.permissionKeys : input.permissionKeys;
        const next = retitled.withPermissions(permissionKeys);

        const unregistered = RoleAuthoringRules.firstUnregisteredKey(catalog, next.permissionKeys);

        if (unregistered !== undefined) {
          throw PermissionCatalogError.unknownKey(unregistered);
        }

        if (
          !RoleGrantRules.canRewriteRole(
            role.permissionKeys,
            next.permissionKeys,
            actor.permissions,
          )
        ) {
          throw RoleManagementError.escalationDenied(role.name);
        }

        await roles.update(next);
        const now = clock.now();
        const changes: AuditChange[] = [];

        if (role.name !== next.name) {
          changes.push({ field: "name", from: role.name, to: next.name });
        }

        if (role.permissionKeys.join(",") !== next.permissionKeys.join(",")) {
          changes.push({
            field: "permissionKeys",
            from: role.permissionKeys.join(","),
            to: next.permissionKeys.join(","),
          });
        }

        await audit?.record(
          AuditEntry.accepted({
            action: "role.permissions_changed",
            resourceType: "role",
            resourceId: next.id.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: next.companyId.value,
            changes,
            correlationId: input.correlationId,
          }),
        );

        return {
          role: next,
          events: IdentityEvents.of(
            IdentityEvents.rolePermissionsChanged({
              companyId: next.companyId.value,
              roleId: next.id.value,
              permissionKeys: next.permissionKeys,
              occurredAt: now.getTime(),
            }),
          ),
        };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof RoleManagementError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "role.permissions_changed",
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
