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
export interface EnablePermissionInput {
  readonly companyId: string;
  readonly permissionKey: string;
  /** Quien habilita: solo puede devolver una clave que el mismo tiene (A2, D23). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La clave que volvio a conceder, ya como identificador validado. */
export interface EnablePermissionResult {
  readonly permissionKey: PermissionKey;
}

/**
 * Volver a habilitar un permiso que la compania habia desactivado (S17, A2, D21, D23).
 *
 * Habilitar **restaura sin perder asignaciones**: la fila de `company_disabled_permission` se va y los
 * roles que nombraban la clave la vuelven a conceder tal como estaban. Es la contracara exacta de
 * `DisablePermission`, y por eso puede existir: si desactivar hubiera borrado la clave o la asignacion,
 * este caso de uso no tendria que restaurar.
 *
 * Una clave que el host ya no registra se rechaza con el error del catalogo, igual que al desactivar:
 * habilitar una clave inexistente dejaria una fila que no concede nada y que nadie podria limpiar
 * despues. Habilitar una clave que no estaba desactivada es un no-op.
 *
 * No pide la guarda de D21 (`disableable`): esa protege la desactivacion, no la vuelta atras.
 *
 * **A2/D23**: habilitar una clave que los roles del actor no nombran es conceder un privilegio que su
 * conjunto de roles no define, por la puerta del catalogo de la compania. La comparacion es contra el
 * conjunto **crudo** de sus roles y no contra el efectivo: con la clave desactivada nadie la tiene, y
 * exigirla en el efectivo volveria imposible la unica operacion que la revierte (D21). Un actor sin
 * roles no habilita nada. La comprobacion y la escritura comparten la transaccion bloqueada de la
 * compania (S2, D24).
 */
export class EnablePermission {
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
    input: EnablePermissionInput,
    audit?: AuditWriter,
  ): Promise<EnablePermissionResult> {
    const companyId = new CompanyId(input.companyId);

    if (!PermissionToggleRules.isRegistered(catalog, input.permissionKey)) {
      throw PermissionCatalogError.unknownKey(input.permissionKey);
    }

    const permissionKey = new PermissionKey(input.permissionKey);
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

        await companyPermissions.enable(companyId, permissionKey);
        await audit?.record(
          AuditEntry.accepted({
            action: "permission.enabled",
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
            action: "permission.enabled",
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
