import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdentityEvent } from "../shared/index.js";
import { loadCompanyMemberships, persistChangedMemberships } from "./membership-collection.js";
import type { CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** La transferencia: quien la cede y quien la recibe, por membresia. */
export interface TransferOwnershipInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  /** La membresia del owner activo que transfiere. Es tambien quien autoriza el cambio. */
  readonly fromMembershipId: string;
  /** La membresia activa que pasa a ser owner. */
  readonly toMembershipId: string;
}

/**
 * Lo que devuelve la transferencia: las membresias que cambiaron, en el orden de la coleccion.
 *
 * Son dos —el que cede pierde el rol y el que recibe lo gana— y viajan juntas para que el host pueda
 * emitir `OwnershipTransferred` (T13) sin volver a leer.
 */
export interface TransferOwnershipResult {
  readonly memberships: readonly Membership[];
  /** `OwnershipTransferred`, con los dos extremos del traspaso (D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Transferencia explicita del ownership (S18, D22).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Un traspaso, no una suma: el owner que transfiere deja de serlo y el destino pasa a serlo en la
 * misma operacion. Asignar el rol `owner` a alguien mas sin que el anterior se baje es otra
 * operacion, y no existe todavia a proposito.
 *
 * Las tres condiciones —el que transfiere es owner **activo**, el que recibe esta **activo** y no es
 * owner todavia— las decide `CompanyMemberships.transferOwnership` sobre la coleccion completa. Aca
 * solo se carga bajo el bloqueo de la compania (D24: la misma carrera que el cupo) y se persisten las
 * dos membresias que cambiaron. Decidir cualquiera de esas reglas con una sola fila dejaria la
 * compania sin owner activo en cuanto dos transferencias se cruzaran.
 */
export class TransferOwnership {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: TransferOwnershipInput,
  ): Promise<TransferOwnershipResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const fromMembershipId = new MembershipId(input.fromMembershipId);
    const toMembershipId = new MembershipId(input.toMembershipId);

    return unitOfWork.runLocked(companyId, async () => {
      const collection = await loadCompanyMemberships(memberships, companyId, ownerRoleId);
      const next = collection.transferOwnership(toMembershipId, fromMembershipId);
      const changed = await persistChangedMemberships(memberships, collection, next);

      return {
        memberships: changed,
        events: IdentityEvents.of(
          IdentityEvents.ownershipTransferred({
            companyId: companyId.value,
            fromMembershipId: fromMembershipId.value,
            toMembershipId: toMembershipId.value,
            occurredAt: clock.now().getTime(),
          }),
        ),
      };
    });
  }
}
