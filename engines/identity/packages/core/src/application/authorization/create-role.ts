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
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, IdGenerator } from "../shared/index.js";
import type { ActorContextPorts, ActorContextProps } from "./actor-context.js";
import { resolveActorContext } from "./actor-context.js";
import { ActorContextError, RoleManagementError } from "./errors.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleAuthoringRules } from "./role-authoring-rules.js";
import { RoleGrantRules } from "./role-grant-rules.js";

/** El alta de un rol propio de la compania (S13, A2, D17, D23). */
export interface CreateRoleInput {
  /** La compania del actor: el rol nace ahi y no puede nacer en otra (D17, D35). */
  readonly companyId: string;
  readonly name: string;
  /**
   * Las claves del rol. Ausente significa un rol sin permisos —es el default del agregado, no un
   * descarte silencioso—; presente pero invalida la rechaza `Role` con su propio error (L13).
   */
  readonly permissionKeys?: readonly string[];
  /** Quien crea: sus permisos efectivos deciden que claves puede declarar (A2, D23). */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** El rol como quedo guardado. Objeto propio para que el evento de T13 entre sin cambiar la firma. */
export interface CreateRoleResult {
  readonly role: Role;
}

/**
 * Crear un rol propio de la compania (S6, S13, D17, D23).
 *
 * Tres negativas, y cada una con su nombre:
 *
 * 1. **D17**: cada clave tiene que estar en el catalogo que el host registro. Una clave que no existe
 *    se rechaza aca y no se guarda, porque un rol que nombra claves inexistentes se ve valido en la
 *    tabla y no concede nada: el peor de los dos mundos.
 * 2. **A2**: el actor tiene que existir, estar activo y ser de esta compania. Sin contexto no se crea
 *    nada; el host conserva su guard HTTP (D29), pero la invariante ya no depende de que se acuerde.
 * 3. **D23**: el rol **no puede declarar claves que el actor no tenga**. Declararlas no le da permisos
 *    a nadie todavia, pero deja escrito el rol que despues se asigna sin que ninguna guarda de
 *    asignacion lo mire: crear el rol con el conjunto ajeno es la primera mitad de la escalada.
 *
 * La forma se valida antes que la politica: el agregado normaliza y rechaza una lista mal formada
 * (`null`, una cadena, una clave que no es texto) y recien despues se pregunta por el catalogo, asi el
 * error que sale es el que corresponde al problema real.
 *
 * El trabajo corre adentro de `runLocked(companyId)` (S2, D24): la guarda se evalua con la compania
 * quieta, igual que las otras escrituras de roles, y el `insert` comparte la serializacion que
 * `UpdateRolePermissions` y `DeleteRole` ya piden.
 */
export class CreateRole {
  private constructor() {}

  static async execute(
    roles: RoleRepository,
    memberships: MembershipRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    companies: CompanyRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    ids: IdGenerator,
    clock: Clock,
    input: CreateRoleInput,
    audit?: AuditWriter,
  ): Promise<CreateRoleResult> {
    const companyId = new CompanyId(input.companyId);
    // Ausente es "sin permisos", que es el default del agregado; `null` no cae aca y lo rechaza `Role`
    // con su propio error (L13).
    const permissionKeys = input.permissionKeys === undefined ? [] : input.permissionKeys;

    const role = new Role({
      id: new RoleId(ids.newId()),
      companyId,
      name: input.name,
      // El inquilino nunca crea un rol de sistema: los base los siembra el motor (D17).
      isSystem: false,
      permissionKeys,
    });

    const unregistered = RoleAuthoringRules.firstUnregisteredKey(catalog, role.permissionKeys);

    if (unregistered !== undefined) {
      throw PermissionCatalogError.unknownKey(unregistered);
    }

    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;

        if (!RoleGrantRules.isWithinActorPermissions(role.permissionKeys, actor.permissions)) {
          throw RoleManagementError.escalationDenied(role.name);
        }

        await roles.insert(role);

        await audit?.record(
          AuditEntry.accepted({
            action: "role.created",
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
            action: "role.created",
            resourceType: "role",
            resourceId: role.id.value,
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
