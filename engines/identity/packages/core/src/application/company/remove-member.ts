import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdentityEvent } from "../shared/index.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireMembership,
} from "./membership-collection.js";
import type { CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** La baja: a quien se da de baja y quien la pide. */
export interface RemoveMemberInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  readonly membershipId: string;
  /**
   * La membresia de quien ejecuta la baja, **dentro de la misma compania**.
   *
   * Es un hecho de tenencia, no una credencial: el host ya autentico al actor y sabe que membresia
   * tiene ahi. Que el actor tenga permiso para administrar miembros es autorizacion, y es T11.
   */
  readonly actorMembershipId: string;
}

/** La membresia como quedo guardada: dada de baja. */
export interface RemoveMemberResult {
  readonly membership: Membership;
  /** `MemberRemoved`: la baja definitiva, que es la unica que libera un asiento (D26, D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Dar de baja a otro miembro de la compania (D22, S18).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Es la baja definitiva, y por eso **es** la operacion que libera un asiento (`occupiesSeat` pasa a
 * falso). No la precede ningun chequeo de cupo: dar de baja nunca puede pasarse del limite.
 *
 * Los invariantes del owner no se reescriben aca. Se carga la coleccion completa adentro del bloqueo
 * de la compania y se delega en `CompanyMemberships.remove`, que es quien sabe que un `admin` no toca
 * a un owner, que un owner inactivo no gobierna y que el ultimo owner activo no se va. El caso de uso
 * solo persiste lo que cambio.
 *
 * Sin el bloqueo, dos owners dandose de baja mutuamente podrian leer los dos la misma coleccion con
 * dos owners activos y dejar la compania en cero: es el mismo problema que el cupo y la misma
 * solucion (D24).
 */
export class RemoveMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: RemoveMemberInput,
  ): Promise<RemoveMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const membershipId = new MembershipId(input.membershipId);
    const actorMembershipId = new MembershipId(input.actorMembershipId);

    return unitOfWork.runLocked(companyId, async () => {
      const collection = await loadCompanyMemberships(memberships, companyId, ownerRoleId);
      const next = collection.remove(membershipId, actorMembershipId);
      const removed = requireMembership(next, membershipId);

      await persistChangedMemberships(memberships, collection, next);

      return {
        membership: removed,
        events: IdentityEvents.of(
          IdentityEvents.memberRemoved({
            companyId: removed.companyId.value,
            membershipId: removed.id.value,
            userId: removed.userId.value,
            occurredAt: clock.now().getTime(),
          }),
        ),
      };
    });
  }
}
