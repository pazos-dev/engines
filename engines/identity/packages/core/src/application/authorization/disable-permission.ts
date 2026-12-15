import { PermissionCatalogError } from "../../domain/permission/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, PermissionKey } from "../../domain/shared/index.js";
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
import { ActorContextError, PermissionManagementError } from "./errors.js";
import { PermissionToggleRules } from "./permission-toggle-rules.js";
import type { CompanyPermissionRepository, RolePermissionReader } from "./ports.js";

/** Que clave de que compania, y quien lo pide (S17, A2, D21). */
export interface DisablePermissionInput {
  readonly companyId: string;
  readonly permissionKey: string;
  /** Quien desactiva: solo puede ocultar una clave que el mismo tiene (A2, D23). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La clave que quedo desactivada, ya como identificador validado. */
export interface DisablePermissionResult {
  readonly permissionKey: PermissionKey;
}

/**
 * Desactivar un permiso de esta compania (S17, A2, D21, D23).
 *
 * **Desactivar no borra nada.** Escribe una fila en `company_disabled_permission`; el permiso sigue en
 * el catalogo, el rol sigue nombrando la clave y la asignacion sigue ahi. Lo unico que cambia es que la
 * clave deja de conceder, porque `PermissionContext` le resta lo desactivado (D27). Habilitar la
 * restaura sin perder la asignacion, que es justo lo que D21 pide y lo que un `DELETE` no daria.
 *
 * Tres negativas, en este orden:
 *
 * 1. **D17/D28**: una clave que el host no registro no se desactiva —no hay nada que desactivar— y el
 *    error es el del catalogo (`UnknownPermissionKeyError`), que nombra la clave.
 * 2. **D21**: una clave que el host marco `disableable: false` no se puede desactivar, porque la
 *    compania se quedaria sin forma de revertir sus propias decisiones.
 * 3. **A2/D23**: el actor tiene que tener la clave. Desactivar una clave que no se tiene es apagarle el
 *    acceso a otro desde un conjunto propio que no la alcanza, la misma escalada que borrar un rol
 *    ajeno. La comprobacion corre adentro del bloqueo de la compania (S2, D24).
 *
 * La clave entra al puerto como `PermissionKey` y no como texto: lo que se persiste ya paso por la
 * forma del identificador (D35), asi que una clave mal escrita no llega a la tabla. Desactivar algo ya
 * desactivado es un no-op y no un error: la fila es la misma.
 */
export class DisablePermission {
  private constructor() {}

  static async execute(
    companyPermissions: CompanyPermissionRepository,
    memberships: MembershipRepository,
    roles: RolePermissionReader,
    catalog: PermissionCatalog,
    companies: CompanyRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: DisablePermissionInput,
    audit?: AuditWriter,
  ): Promise<DisablePermissionResult> {
    const companyId = new CompanyId(input.companyId);

    if (!PermissionToggleRules.isRegistered(catalog, input.permissionKey)) {
      throw PermissionCatalogError.unknownKey(input.permissionKey);
    }

    const permissionKey = new PermissionKey(input.permissionKey);

    if (!PermissionToggleRules.isDisableable(catalog, permissionKey)) {
      throw PermissionManagementError.notDisableable(permissionKey);
    }

    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;

        if (!actor.hasRolePermission(permissionKey)) {
          throw PermissionManagementError.escalationDenied(permissionKey);
        }

        await companyPermissions.disable(companyId, permissionKey);
        await audit?.record(
          AuditEntry.accepted({
            action: "permission.disabled",
            resourceType: "permission",
            resourceId: permissionKey.value,
            occurredAt: clock.now().getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return { permissionKey };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof PermissionManagementError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "permission.disabled",
            resourceType: "permission",
            resourceId: permissionKey.value,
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
