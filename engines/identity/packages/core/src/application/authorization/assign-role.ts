import type { Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type { CompanyUnitOfWork, MembershipRepository } from "../company/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdentityEvent } from "../shared/index.js";
import { RoleManagementError } from "./errors.js";
import { GetEffectivePermissions } from "./get-effective-permissions.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleGrantRules } from "./role-grant-rules.js";
import { requireCompanyRole } from "./role-reads.js";

/** La asignacion: a que membresia, que rol y quien la pide (D23, D27). */
export interface AssignRoleInput {
  readonly companyId: string;
  readonly membershipId: string;
  readonly roleId: string;
  /** Quien asigna: sus permisos efectivos deciden si el rol excede los propios (D23). */
  readonly actorUserId: string;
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
 * Los permisos del actor se resuelven **una vez** por request (D27, L11) y con eso alcanza para todas
 * las claves del rol que se quiere asignar. La negativa (`RoleEscalationDeniedError`) nombra el rol y
 * no enumera el conjunto del actor: un mensaje que repita lo que el actor si puede hacer es un mapa de
 * privilegios en un log (D37).
 *
 * La asignacion se serializa con `runLocked(companyId)` (S6): `AssignRole` y `RevokeRole` modifican los
 * mismos roles de una membresia y leer-modificar-escribir sin bloqueo perderia una de las dos
 * escrituras concurrentes. El mismo bloqueo de compania de D24 serializa ambos caminos.
 */
export class AssignRole {
  private constructor() {}

  static async execute(
    roles: RoleRepository,
    memberships: MembershipRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: AssignRoleInput,
  ): Promise<AssignRoleResult> {
    const companyId = new CompanyId(input.companyId);
    const membershipId = new MembershipId(input.membershipId);
    const roleId = new RoleId(input.roleId);

    return unitOfWork.runLocked(companyId, async () => {
      const { permissions } = await GetEffectivePermissions.execute(
        memberships,
        roles,
        companyPermissions,
        catalog,
        { companyId: input.companyId, userId: input.actorUserId },
      );

      const role = await requireCompanyRole(roles, companyId, roleId);

      if (!RoleGrantRules.isWithinActorPermissions(role.permissionKeys, permissions)) {
        throw RoleManagementError.escalationDenied(role.name);
      }

      const membership = await memberships.findById(companyId, membershipId);

      if (membership === null) {
        throw RoleManagementError.unknownMembership(companyId, membershipId);
      }

      // `assignRole` no duplica: la membresia normaliza sus ids al construirse (S19).
      const next = membership.assignRole(roleId);

      await memberships.update(next);

      return {
        membership: next,
        events: IdentityEvents.of(
          IdentityEvents.roleAssigned({
            companyId: next.companyId.value,
            membershipId: next.id.value,
            roleId: roleId.value,
            occurredAt: clock.now().getTime(),
          }),
        ),
      };
    });
  }
}
