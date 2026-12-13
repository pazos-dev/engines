import { TextRules } from "../shared/rules/text.js";
import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { RoleId } from "../shared/value-objects/role-id.js";
import type { RoleProps } from "./dto.js";
import { RoleError } from "./errors.js";
import { MAX_ROLE_NAME_LENGTH, RoleRules } from "./rules.js";

/**
 * Rol de una compania, con sus permisos por clave opaca (S6, D17).
 *
 * Inmutable: cambiar los permisos devuelve un rol nuevo, asi una membresia que ya lo tenia asignado
 * no cambia de permisos por detras. Borrarlo no es cosa del agregado —lo hace el caso de uso—, pero
 * el agregado decide si puede: un rol de sistema o con miembros no se borra (S16, D20).
 */
export class Role {
  readonly id: RoleId;
  readonly companyId: CompanyId;
  readonly name: string;
  readonly isSystem: boolean;
  readonly permissionKeys: readonly string[];

  constructor(props: RoleProps) {
    if (!TextRules.isNonEmptyText(props.name)) {
      throw RoleError.invalidName();
    }

    const name = TextRules.normalizeText(props.name);

    if (!TextRules.isWithinLength(name, MAX_ROLE_NAME_LENGTH)) {
      throw RoleError.nameTooLong();
    }

    // Una bandera ausente es un rol propio. Una presente pero invalida, `null` incluido, no se
    // convierte en `false`: eso volveria borrable un rol de sistema.
    const isSystem = props.isSystem === undefined ? false : props.isSystem;

    if (typeof isSystem !== "boolean") {
      throw RoleError.invalidSystemFlag(isSystem);
    }

    this.id = props.id;
    this.companyId = props.companyId;
    this.name = name;
    this.isSystem = isSystem;
    this.permissionKeys = Role.normalizePermissionKeys(props.permissionKeys);
    Object.freeze(this);
  }

  hasPermission(permissionKey: string): boolean {
    return this.permissionKeys.includes(permissionKey);
  }

  /** Los permisos de un rol se cambian con un rol nuevo, nunca mutando el existente. */
  withPermissions(permissionKeys: readonly string[]): Role {
    return new Role({
      id: this.id,
      companyId: this.companyId,
      name: this.name,
      isSystem: this.isSystem,
      permissionKeys,
    });
  }

  /**
   * Refusal del borrado (S16, D20). No borra: el caso de uso reasigna y vuelve a intentar.
   *
   * El conteo lo lee la aplicacion, que es la unica que puede consultar los miembros del rol.
   */
  assertCanBeDeleted(memberCount: number): void {
    if (!Number.isInteger(memberCount) || memberCount < 0) {
      throw RoleError.invalidMemberCount(memberCount);
    }

    const verdict = RoleRules.deletionVerdict(this.isSystem, memberCount);

    if (verdict === "system-role") {
      throw RoleError.systemRoleNotDeletable(this.name);
    }

    if (verdict === "in-use") {
      throw RoleError.inUse(memberCount, this.name);
    }
  }

  /**
   * Una lista ausente deja el rol sin permisos. Una presente pero invalida —`null` incluido— se
   * rechaza en vez de degradar el rol a "sin permisos", que seria un cambio de privilegios callado.
   */
  private static normalizePermissionKeys(permissionKeys: unknown): readonly string[] {
    if (permissionKeys === undefined) {
      return Object.freeze([]);
    }

    if (!Array.isArray(permissionKeys)) {
      throw RoleError.invalidPermissionKeys(permissionKeys);
    }

    const unique: string[] = [];

    for (const permissionKey of permissionKeys) {
      if (!TextRules.isNonEmptyText(permissionKey)) {
        throw RoleError.invalidPermissionKey(permissionKey);
      }

      const key = TextRules.normalizeText(permissionKey);

      if (!unique.includes(key)) {
        unique.push(key);
      }
    }

    return Object.freeze(unique);
  }
}
