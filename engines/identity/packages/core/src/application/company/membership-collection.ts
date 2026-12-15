import {
  CompanyMemberships,
  type Membership,
  OwnershipError,
} from "../../domain/membership/index.js";
import type { CompanyId, MembershipId, RoleId, UserId } from "../../domain/shared/index.js";
import type { ActorReference } from "../authorization/actor-context.js";
import { ActorContextError } from "../authorization/errors.js";
import type { UserRepository } from "../identity/ports.js";
import type { MembershipRepository } from "./ports.js";

/**
 * Cargar la compania entera como coleccion de membresias, **adentro** del bloqueo (D16, D24, D22).
 *
 * Los invariantes del owner se deciden sobre la coleccion completa: "el ultimo owner activo" no se
 * puede contestar mirando una fila. Por eso cada mutacion de esta mitad lee todas las membresias de la
 * compania en lugar de buscar la suya y escribirla.
 *
 * Despues de cargar se verifica que la coleccion tenga un owner activo. Una compania sin ninguno es
 * un dato roto —el invariante se rompio por fuera de estas operaciones— y mutarla lo propagaria: el
 * caso de uso prefiere decirlo con el error del dominio antes que escribir sobre una compania que ya
 * esta mal.
 */
export async function loadCompanyMemberships(
  memberships: MembershipRepository,
  companyId: CompanyId,
  ownerRoleId: RoleId,
  users?: UserRepository,
): Promise<CompanyMemberships> {
  const known = await memberships.listByCompany(companyId);
  const inactiveUserIds = await inactiveUsersOf(memberships, companyId, known, ownerRoleId, users);
  const collection = new CompanyMemberships({
    memberships: known,
    ownerRoleId,
    ...(inactiveUserIds.length === 0 ? {} : { inactiveUserIds }),
  });

  collection.assertHasActiveOwner();

  return collection;
}

async function inactiveUsersOf(
  memberships: MembershipRepository,
  companyId: CompanyId,
  known: readonly Membership[],
  ownerRoleId: RoleId,
  users: UserRepository | undefined,
): Promise<readonly UserId[]> {
  if (memberships.inactiveUserIdsByCompany !== undefined) {
    return memberships.inactiveUserIdsByCompany(companyId);
  }

  if (users === undefined) {
    return [];
  }

  const owners = new Map<string, Membership>();

  for (const membership of known) {
    if (membership.isActive && membership.hasRole(ownerRoleId)) {
      owners.set(membership.userId.value, membership);
    }
  }

  const inactive: UserId[] = [];

  for (const membership of owners.values()) {
    const owner = await users.findById(membership.userId);

    if (owner === null || !owner.isActive) {
      inactive.push(membership.userId);
    }
  }

  return inactive;
}

/**
 * La membresia que la operacion pide, o el error del dominio.
 *
 * `CompanyMemberships` ya resuelve esto adentro de `remove`, `leave`, `demote` y `transferOwnership`
 * con `OwnershipError.unknownMembership`. Una operacion que no pasa por ahi —suspender, que es una
 * transicion del `Membership` y no una regla del owner— usa esto para que el desenlace tenga el mismo
 * nombre que en las demas: una membresia que no esta en la compania es un error, no un `null`.
 */
export function requireMembership(
  collection: CompanyMemberships,
  membershipId: MembershipId,
): Membership {
  const membership = collection.find(membershipId);

  if (membership === undefined) {
    throw OwnershipError.unknownMembership(membershipId);
  }

  return membership;
}

/**
 * La membresia que el actor declaro, adentro de la coleccion de la compania (A2).
 *
 * Es la contracara de `resolveActorContext` para los caminos que no leen permisos: suspender, dar de
 * baja y transferir solo necesitan saber **quien** actua y que esa membresia sea suya. La coleccion se
 * cargo con el bloqueo tomado, asi que lo que se valida es el estado de hoy y no el de la request.
 *
 * El `userId` se compara a proposito: sin eso, un host con un bug de identificadores daria de baja o
 * transferiria en nombre de otra persona con solo pasar su id de membresia. Que la membresia este
 * activa lo deciden las reglas del ownership, que son las que ya tenian el desenlace con nombre
 * (`InactiveActorError`); repetirlo aca seria una segunda definicion de lo mismo.
 */
export function requireActorMembership(
  collection: CompanyMemberships,
  actor: ActorReference,
): Membership {
  const membership = requireMembership(collection, actor.membershipId);

  if (!membership.userId.equals(actor.userId)) {
    throw ActorContextError.membershipMismatch();
  }

  return membership;
}

/**
 * La coleccion con una membresia reemplazada por su version nueva.
 *
 * `CompanyMemberships` reemplaza adentro de cada operacion suya, pero no expone ese paso: suspender no
 * es una operacion del agregado, es una transicion del `Membership` que despues hay que volver a
 * mirar como coleccion para saber si la compania conserva un owner activo. Esto arma esa coleccion
 * nueva sin reimplementar ninguna regla: quien decide sigue siendo el dominio (`assertHasActiveOwner`).
 */
export function replacingMembership(
  collection: CompanyMemberships,
  membership: Membership,
): CompanyMemberships {
  return new CompanyMemberships({
    memberships: collection.memberships.map((known) =>
      known.id.equals(membership.id) ? membership : known,
    ),
    ownerRoleId: collection.ownerRoleId,
    inactiveUserIds: collection.inactiveUserIds,
  });
}

/**
 * Persistir **solo** las membresias que la operacion cambio, y devolverlas.
 *
 * La coleccion entra y sale entera —asi lo pide la regla del owner—, pero escribir las que nadie toco
 * seria trabajo de mas y, en el adaptador, filas bloqueadas de gusto. La comparacion mira el estado y
 * los roles, que es todo lo que una operacion de esta mitad cambia.
 *
 * Las escrituras se hacen de a una y en orden estable de id: comparten la conexion de la transaccion
 * de la compania, asi que paralelizarlas no acelera nada y desordenaria el orden de adquisicion de
 * bloqueos de fila; con el id como criterio, dos transacciones que cambien el mismo par de
 * membresias toman las filas en el mismo orden. El trabajo queda acotado al conjunto cambiado y cada
 * adaptador difea solo sus filas hijas (A13).
 */
export async function persistChangedMemberships(
  memberships: MembershipRepository,
  before: CompanyMemberships,
  after: CompanyMemberships,
): Promise<readonly Membership[]> {
  const changed = after.memberships
    .filter((membership) => {
      const previous = before.find(membership.id);

      return previous === undefined || !sameMembership(previous, membership);
    })
    .toSorted((left, right) => left.id.value.localeCompare(right.id.value));

  for (const membership of changed) {
    await memberships.update(membership);
  }

  return changed;
}

function sameMembership(left: Membership, right: Membership): boolean {
  return (
    left.status === right.status &&
    left.roleIds.length === right.roleIds.length &&
    left.roleIds.every((roleId) => right.hasRole(roleId))
  );
}
