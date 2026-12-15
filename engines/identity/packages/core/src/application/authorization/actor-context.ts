import { Membership, OwnershipRules } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, MembershipId, UserId } from "../../domain/shared/index.js";
import type { PermissionKey, RoleId } from "../../domain/shared/index.js";
import type { MembershipRepository } from "../company/index.js";
import type { UserRepository } from "../identity/ports.js";
import { ActorContextError } from "./errors.js";
import { GetEffectivePermissions } from "./get-effective-permissions.js";
import { PermissionContext } from "./permission-context.js";
import type { CompanyPermissionRepository, RolePermissionReader } from "./ports.js";

/**
 * Lo que el host declara del actor de una escritura de privilegios (A2).
 *
 * Son los tres ids que el host ya tiene despues de autenticar: quien pide, en que compania y con que
 * membresia. **Los permisos no vienen aca**: se resuelven adentro del bloqueo de la compania, porque
 * un conjunto que viaja desde afuera es un conjunto que puede estar viejo justo cuando decide.
 */
export interface ActorContextProps {
  readonly companyId: string;
  readonly userId: string;
  readonly membershipId: string;
}

/**
 * La referencia del actor ya validada como forma y como compania (A2).
 *
 * Existe para los caminos que no necesitan permisos —suspender, dar de baja, transferir— y que por eso
 * no leen el catalogo: la membresia del actor sale de la coleccion de la compania, adentro del bloqueo,
 * y ahi mismo la revisan las reglas del ownership.
 */
export interface ActorReference {
  readonly companyId: CompanyId;
  readonly userId: UserId;
  readonly membershipId: MembershipId;
}

/** Los puertos que resuelven el actor: sus permisos efectivos y su membresia (A2, D27). */
export interface ActorContextPorts {
  readonly users: UserRepository;
  readonly memberships: MembershipRepository;
  readonly roles: RolePermissionReader;
  readonly companyPermissions: CompanyPermissionRepository;
  readonly catalog: PermissionCatalog;
}

/**
 * El actor de una escritura de privilegios, ya resuelto y verificado (A2, S18).
 *
 * Es la extension mas chica de `PermissionContext`: el mismo contexto de permisos mas la membresia que
 * lo sostiene, porque hay protecciones que **no** se contestan con claves —solo un owner activo dispone
 * del rol `owner` (A3)— y para eso hace falta el rol asignado, no el permiso concedido.
 *
 * Falla cerrado en el constructor, y por eso no hay una instancia invalida dando vueltas: sin membresia,
 * con una membresia que no esta activa, con ids que no se corresponden o con companias distintas, se
 * rechaza con su nombre. Es la invariante que el host ya cuidaba en su guard HTTP (D29) y que ahora no
 * depende de que se acuerde.
 */
export class ActorContext {
  readonly membership: Membership;
  readonly permissions: PermissionContext;
  /** Lo que los roles de la membresia definen, crudo: incluye lo que la compania desactivo (D21). */
  readonly rolePermissionKeys: ReadonlySet<string>;

  constructor(props: {
    readonly membership: Membership;
    readonly permissions: PermissionContext;
    readonly rolePermissionKeys: ReadonlySet<string>;
  }) {
    if (props === null || typeof props !== "object") {
      throw ActorContextError.missing();
    }

    const membership = props.membership;
    const permissions = props.permissions;

    if (!(membership instanceof Membership)) {
      throw ActorContextError.missing("membership");
    }

    if (!(permissions instanceof PermissionContext)) {
      throw ActorContextError.missing("permission context");
    }

    if (!(props.rolePermissionKeys instanceof Set)) {
      throw ActorContextError.missing("role permission set");
    }

    if (
      permissions.membershipId === undefined ||
      !permissions.membershipId.equals(membership.id) ||
      !permissions.userId.equals(membership.userId)
    ) {
      throw ActorContextError.membershipMismatch();
    }

    if (!permissions.companyId.equals(membership.companyId)) {
      throw ActorContextError.companyMismatch();
    }

    // L15: una membresia suspendida o dada de baja no actua, ni siquiera para administrar privilegios.
    if (!membership.isActive || !permissions.membershipActive) {
      throw ActorContextError.inactive();
    }

    this.membership = membership;
    this.permissions = permissions;
    this.rolePermissionKeys = props.rolePermissionKeys;
    Object.freeze(this);
  }

  get companyId(): CompanyId {
    return this.membership.companyId;
  }

  get userId(): UserId {
    return this.membership.userId;
  }

  get membershipId(): MembershipId {
    return this.membership.id;
  }

  /** Los permisos efectivos, resueltos una vez por request (D27). */
  keys(): readonly string[] {
    return this.permissions.keys();
  }

  has(permissionKey: string | PermissionKey): boolean {
    return this.permissions.has(permissionKey);
  }

  /**
   * Si los roles de la membresia **nombran** la clave, aunque la compania la haya desactivado.
   *
   * Es la comparacion de devolver una clave desactivada: la clave no la tiene nadie mientras esta
   * desactivada, asi que exigirla en `has` volveria imposible la unica operacion que la revierte. Lo
   * que se compara sigue siendo un conjunto de claves del rol, nunca el nombre del rol (D23).
   */
  hasRolePermission(permissionKey: string | PermissionKey): boolean {
    const text = typeof permissionKey === "string" ? permissionKey : permissionKey.value;

    return this.rolePermissionKeys.has(text);
  }

  roleIds(): readonly RoleId[] {
    return this.membership.roleIds;
  }

  /**
   * A3: si el actor manda sobre el ownership. Se contesta con el rol asignado y el estado de la
   * membresia, **nunca** con el conjunto de claves: un admin con todas las claves sigue sin poder
   * tocar a un owner.
   */
  canGovernOwners(ownerRoleId: RoleId): boolean {
    return OwnershipRules.canGovernOwners(this.membership, ownerRoleId);
  }
}

/**
 * La referencia declarada por el host, normalizada y atada a la compania del objetivo (A2).
 *
 * Ausente es un error con nombre, no un actor anonimo: un camino que concede privilegios sin decir
 * quien los concede es exactamente el que esta tarea cierra. La compania del contexto tiene que ser la
 * del objetivo, porque un contexto de otra compania es un contexto de otro inquilino (D35, L15).
 */
export function actorReferenceOf(input: unknown, companyId: CompanyId): ActorReference {
  if (input === null || typeof input !== "object") {
    throw ActorContextError.missing();
  }

  const props = input as ActorContextProps;

  return {
    companyId: actorCompanyOf(props.companyId, companyId),
    userId: new UserId(actorText(props.userId, "user id")),
    membershipId: new MembershipId(actorText(props.membershipId, "membership id")),
  };
}

/**
 * El actor con su membresia y sus permisos efectivos, resueltos **adentro** del bloqueo (A2, D27).
 *
 * Se llama desde el trabajo de la unidad de trabajo, no antes: lo que decide la guarda anti-escalada
 * es el conjunto de claves que el actor tiene cuando la escritura ocurre, no el que tenia cuando el
 * host armo la request.
 *
 * Los tres desenlaces que no llegan a construir el contexto:
 *
 * - el usuario no tiene membresia en esa compania, o la que declaro no es la suya: el mismo error, para
 *   no convertir el id de una membresia ajena en un oraculo;
 * - la membresia no esta activa: el constructor del contexto lo rechaza (L15);
 * - lo anterior ya se rechazo por la compania en `actorReferenceOf` (D35).
 */
export async function resolveActorContext(
  ports: ActorContextPorts,
  input: unknown,
  companyId: CompanyId,
): Promise<ActorContext> {
  const reference = actorReferenceOf(input, companyId);
  await requireActiveActorUser(ports.users, reference.userId);
  const { permissions, membership, rolePermissionKeys } = await GetEffectivePermissions.execute(
    ports.memberships,
    ports.roles,
    ports.companyPermissions,
    ports.catalog,
    { companyId: companyId.value, userId: reference.userId.value },
  );

  if (membership === null || !membership.id.equals(reference.membershipId)) {
    throw ActorContextError.unknownMembership(companyId, reference.membershipId);
  }

  return new ActorContext({ membership, permissions, rolePermissionKeys });
}

/**
 * Exige que el usuario del actor exista y este activo (S3, JD-B-007).
 *
 * Se reusa en la aceptacion de invitaciones para revalidar al emisor persistido: un emisor
 * suspendido o eliminado no sostiene la invitacion aunque su membresia siga activa.
 */
export async function requireActiveActorUser(users: UserRepository, userId: UserId): Promise<void> {
  const user = await users.findById(userId);

  if (user === null || !user.isActive) {
    throw ActorContextError.inactiveUser();
  }
}

function actorCompanyOf(value: unknown, companyId: CompanyId): CompanyId {
  const company = new CompanyId(actorText(value, "company id"));

  if (!company.equals(companyId)) {
    throw ActorContextError.companyMismatch();
  }

  return company;
}

function actorText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw ActorContextError.missing(field);
  }

  return value;
}
