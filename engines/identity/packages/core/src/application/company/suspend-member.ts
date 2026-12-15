import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireMembership,
  replacingMembership,
} from "./membership-collection.js";
import type { CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** La membresia a suspender dentro de su compania. */
export interface SuspendMemberInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  readonly membershipId: string;
}

/** La membresia como quedo guardada. */
export interface SuspendMemberResult {
  readonly membership: Membership;
}

/**
 * Suspender la membresia de una persona en una compania (S20, D26, D30).
 *
 * **No libera cupo.** Una membresia suspendida sigue ocupando su asiento (`occupiesSeat` es verdadero
 * para activa y suspendida), asi que este caso de uso no mira el cupo ni llama a `SeatLimitReader`:
 * suspender seria la forma obvia de esquivar el limite del plan. Solo la baja definitiva libera el
 * lugar, y eso es `RemoveMember`/`LeaveCompany`.
 *
 * Lo que si cambia es quien gobierna: una membresia suspendida conserva sus roles, pero no manda
 * (L15). Por eso la operacion se hace sobre la coleccion completa, adentro del bloqueo de la compania,
 * y la coleccion resultante se la pregunta al dominio con `assertHasActiveOwner`: suspender al ultimo
 * owner activo dejaria la compania sin gobierno y se rechaza con el error del dominio.
 *
 * La transicion `active -> suspended` la decide el `Membership` (D30): suspender algo ya suspendido o
 * ya dado de baja es un error del agregado, no un `if` de esta capa.
 */
export class SuspendMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    unitOfWork: CompanyUnitOfWork,
    input: SuspendMemberInput,
  ): Promise<SuspendMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const membershipId = new MembershipId(input.membershipId);

    return unitOfWork.runLocked(companyId, async () => {
      const collection = await loadCompanyMemberships(memberships, companyId, ownerRoleId);
      const target = requireMembership(collection, membershipId);
      const next = replacingMembership(collection, target.suspend());

      // Suspender no libera cupo (D26), pero cambia quien gobierna (L15): una membresia suspendida
      // conserva el rol `owner` y deja de contar como owner activo. La coleccion resultante se la
      // pregunta al dominio, que es quien sabe que la compania no se puede quedar sin gobierno (S18).
      next.assertHasActiveOwner();
      await persistChangedMemberships(memberships, collection, next);

      return { membership: requireMembership(next, membershipId) };
    });
  }
}
