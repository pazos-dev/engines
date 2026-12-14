import { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId, UserId } from "../../domain/shared/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdentityEvent, IdGenerator } from "../shared/index.js";
import { MembershipManagementError } from "./errors.js";
import type {
  CompanyRoleReader,
  CompanyUnitOfWork,
  MembershipRepository,
  PendingInvitationReader,
  SeatLimitReader,
} from "./ports.js";
import { requireCompanyRoles } from "./role-lookup.js";
import { readCompanySeats, requireAvailableSeat } from "./seat-usage.js";

/** Lo que pide el host para sumar a alguien a una compania que ya existe. */
export interface AddMemberInput {
  readonly companyId: string;
  /** El usuario, ya resuelto y guardado por el host: el motor no crea usuarios desde aca. */
  readonly userId: string;
  /** Los roles con los que entra. El motor no agrega ninguno por su cuenta (D17, D23). */
  readonly roleIds: readonly string[];
}

/**
 * La membresia que quedo guardada.
 *
 * Objeto propio y no la entidad suelta para que los eventos de T13 (`MemberJoined`) entren sin cambiar
 * la firma del caso de uso ni la de quien lo llama.
 */
export interface AddMemberResult {
  readonly membership: Membership;
  /** `MemberJoined`, armado recien despues de que el asiento existio de verdad (D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Sumar un miembro a una compania (S2, S15, S10).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Es la mutacion que **si** consume cupo, asi que es la que obedece D16 al pie de la letra:
 *
 * 1. Se abre la unidad de trabajo bloqueada por la compania (`runLocked`). A partir de ahi el adaptador
 *    tiene `SELECT ... FOR UPDATE` sobre la fila de `company` y dos altas simultaneas se serializan.
 *    Contar antes del bloqueo —aunque sea adentro de una transaccion— deja que las dos lean el mismo
 *    numero y entren las dos: ese es exactamente el bug que D16 existe para evitar.
 * 2. Adentro se valida que cada rol pedido exista en la compania (S17, D35): una referencia ajena o
 *    de otro inquilino no se guarda ni se convierte en membresia.
 * 3. Se lee `maxUsers` y recien despues se cuentan los asientos: activas + suspendidas +
 *    invitaciones pendientes (D19, D26).
 * 4. Se rechaza al usuario que ya tiene membresia en la compania, sin distinguir estado: el unico de
 *    D35 tampoco distingue. La pregunta se contesta con la misma lectura que ya se hizo para contar,
 *    sin una segunda consulta.
 * 5. Se rechaza el alta si no queda asiento, con un error con nombre que dice el limite.
 * 6. Recien entonces se escribe, y se escribe una membresia `active` con los roles que el host mando.
 *
 * Lo que **no** hace: no decide si quien pide el alta tiene permiso —eso es `require` de T11— ni crea
 * el usuario ni resuelve el plan. El correo, el usuario y el rol son del host.
 */
export class AddMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    roles: CompanyRoleReader,
    seats: SeatLimitReader,
    invitations: PendingInvitationReader,
    unitOfWork: CompanyUnitOfWork,
    ids: IdGenerator,
    clock: Clock,
    input: AddMemberInput,
  ): Promise<AddMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const userId = new UserId(input.userId);

    // La forma de la entrada se valida antes de tomar el bloqueo: no tiene sentido serializar contra
    // una compania para despues rechazar un rol mal formado.
    const membership = new Membership({
      id: new MembershipId(ids.newId()),
      companyId,
      userId,
      status: "active",
      roleIds: input.roleIds.map((roleId) => new RoleId(roleId)),
    });

    return unitOfWork.runLocked(companyId, async () => {
      await requireCompanyRoles(roles, companyId, membership.roleIds);
      const now = clock.now();
      const usage = await readCompanySeats(seats, memberships, invitations, companyId, now);

      if (usage.memberships.some((known) => known.userId.equals(userId))) {
        throw MembershipManagementError.alreadyMember(companyId, userId);
      }

      requireAvailableSeat(usage);
      const insertion = await memberships.insert(membership);
      if (insertion.status === "alreadyExists") {
        throw MembershipManagementError.alreadyMember(companyId, userId);
      }

      return {
        membership,
        events: IdentityEvents.of(
          IdentityEvents.memberJoined({
            companyId: membership.companyId.value,
            membershipId: membership.id.value,
            userId: membership.userId.value,
            occurredAt: now.getTime(),
          }),
        ),
      };
    });
  }
}
