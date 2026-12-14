import { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, MembershipId, PermissionKey, UserId } from "../../domain/shared/index.js";
import { AuthorizationError } from "./errors.js";
import { PermissionRules } from "./permission-rules.js";

/**
 * Lo que hace falta para armar el contexto de una request.
 *
 * `catalog` y las claves desactivadas **no se guardan**: entran para decidir que concede el contexto
 * y se descartan. Lo que queda adentro es el resultado ya resuelto, que es lo unico que la
 * autorizacion consulta despues (L11).
 */
export interface PermissionContextProps {
  readonly companyId: CompanyId;
  readonly userId: UserId;
  /** Ausente: el usuario no tiene membresia en la compania (o todavia no se resolvio ninguna). */
  readonly membershipId?: MembershipId;
  /** Si la membresia esta activa (S18): el guard anti-escalada exige una membresia activa. */
  readonly membershipActive?: boolean;
  /** El catalogo que el host registro (D28): una clave que no esta ahi no concede nada. */
  readonly catalog: PermissionCatalog;
  /** La union de las claves de los roles de la membresia (`resolveEffectivePermissions`). */
  readonly permissionKeys?: readonly string[];
  /** Lo que la compania desactivo (`company_disabled_permission`, D21). */
  readonly disabledPermissionKeys?: readonly string[];
}

/**
 * Los permisos efectivos de un usuario en una compania, resueltos una vez por request (S19, D27,
 * L11).
 *
 * Esto es lo que `Authorization.can()` recibe: no un arreglo de strings que cada llamador vuelva a
 * intersectar, sino la decision ya tomada. El constructor aplica las tres reglas de D27 en un solo
 * lugar, y por eso el contexto no puede contradecirlas:
 *
 * 1. union de las claves de los roles de la membresia —lo que llega en `permissionKeys`—;
 * 2. **interseccion con el catalogo**: una clave que el host ya no registra no concede nada (D28);
 * 3. **menos** las que la compania desactivo (D21).
 *
 * El estado de la membresia no se mira aca: quien resuelve (`GetEffectivePermissions`) entrega una
 * lista vacia para una membresia que no esta activa, porque un miembro suspendido no actua (L15). Un
 * contexto vacio es un contexto valido y niega todo.
 *
 * Es inmutable: la lista de claves es una copia congelada y ordenada, y el conjunto con el que se
 * responde `has()` no sale de aca.
 */
export class PermissionContext {
  readonly companyId: CompanyId;
  readonly userId: UserId;
  readonly membershipId: MembershipId | undefined;
  readonly membershipActive: boolean;
  private readonly granted: ReadonlySet<string>;
  private readonly grantedKeys: readonly string[];

  constructor(props: PermissionContextProps) {
    const source = contextProps(props);
    const catalog = catalogOf(source.catalog);
    const disabled = new Set(keyListOf(source.disabledPermissionKeys, "disabled permission list"));
    const granted = new Set<string>();

    for (const permissionKey of keyListOf(source.permissionKeys, "permission list")) {
      if (PermissionRules.grants(catalog, disabled, permissionKey)) {
        granted.add(permissionKey);
      }
    }

    this.companyId = companyIdOf(source.companyId);
    this.userId = userIdOf(source.userId);
    this.membershipId = membershipIdOf(source.membershipId);
    this.membershipActive = membershipActiveOf(source.membershipActive, this.membershipId);
    this.granted = granted;
    this.grantedKeys = Object.freeze([...granted].toSorted());
    Object.freeze(this);
  }

  /**
   * Si este contexto concede la clave.
   *
   * `false` para todo lo que no conceda, incluida una clave que el catalogo no registra y algo que
   * ni siquiera es una clave: una fila vieja no puede tumbar la request que la consulta (D29). La
   * forma no se valida con `PermissionKey` a proposito —un rol puede nombrar una clave que ya no
   * cumple la forma, y negar es mas barato que tirar—.
   */
  has(permissionKey: string | PermissionKey): boolean {
    const text = typeof permissionKey === "string" ? permissionKey : textOf(permissionKey);

    return text === undefined ? false : this.granted.has(text);
  }

  /** Las claves concedidas, ordenadas y como copia congelada. */
  keys(): readonly string[] {
    return this.grantedKeys;
  }
}

function contextProps(value: unknown): PermissionContextProps {
  if (value === null || typeof value !== "object") {
    throw AuthorizationError.invalidContext("properties", value);
  }

  return value as PermissionContextProps;
}

function catalogOf(value: unknown): PermissionCatalog {
  if (!(value instanceof PermissionCatalog)) {
    throw AuthorizationError.invalidContext("permission catalog", value);
  }

  return value;
}

function companyIdOf(value: unknown): CompanyId {
  if (!(value instanceof CompanyId)) {
    throw AuthorizationError.invalidContext("company id", value);
  }

  return value;
}

function userIdOf(value: unknown): UserId {
  if (!(value instanceof UserId)) {
    throw AuthorizationError.invalidContext("user id", value);
  }

  return value;
}

/** Ausente es "no es miembro"; presente pero invalido, `null` incluido, se rechaza (L13). */
function membershipIdOf(value: unknown): MembershipId | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!(value instanceof MembershipId)) {
    throw AuthorizationError.invalidContext("membership id", value);
  }

  return value;
}

/** Ausente se deriva de la presencia del id; presente pero invalido se rechaza (L13). */
function membershipActiveOf(value: unknown, membershipId: MembershipId | undefined): boolean {
  if (value === undefined) {
    return membershipId !== undefined;
  }

  if (typeof value !== "boolean") {
    throw AuthorizationError.invalidContext("membership active flag", value);
  }

  return value;
}

/**
 * Una lista de claves.
 *
 * Ausente es una lista vacia —denegar todo es el default seguro—; presente pero invalida, `null`
 * incluido, se rechaza en vez de degradarse a vacia, que seria cambiar los permisos en silencio
 * (L13). Cada entrada tiene que ser texto no vacio: una clave que no es texto no es una clave, y
 * colarla en el conjunto dejaria un `undefined` dando vueltas.
 */
function keyListOf(value: unknown, field: string): readonly string[] {
  if (value === undefined) {
    return Object.freeze([]);
  }

  if (!Array.isArray(value)) {
    throw AuthorizationError.invalidContext(field, value);
  }

  const keys: string[] = [];

  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw AuthorizationError.invalidContext(field, entry);
    }

    keys.push(entry.trim());
  }

  return Object.freeze(keys);
}

function textOf(permissionKey: unknown): string | undefined {
  return permissionKey instanceof PermissionKey ? permissionKey.value : undefined;
}
