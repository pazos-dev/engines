import { DomainError } from "../shared/errors/domain-error.js";
import { MAX_ROLE_NAME_LENGTH } from "./rules.js";

/**
 * Raiz de los errores del rol.
 *
 * El borrado (S16, D20) se modela como refusal: el dominio dice por que no se puede y con cuantos
 * miembros, y la baja la ejecuta el caso de uso. Reasignar es una decision del owner, no un efecto
 * silencioso de un borrado.
 */
export class RoleError extends DomainError {
  static invalidName(message = "role name must be a non-empty text"): RoleError {
    return new RoleError(message, "InvalidRoleNameError");
  }

  static nameTooLong(maxLength = MAX_ROLE_NAME_LENGTH): RoleError {
    return new RoleError(
      `role name cannot be longer than ${maxLength} characters`,
      "RoleNameTooLongError",
    );
  }

  static invalidSystemFlag(value: unknown): RoleError {
    return new RoleError(
      `role system flag must be a boolean, got ${String(value)}`,
      "InvalidRoleSystemFlagError",
    );
  }

  static invalidPermissionKeys(value: unknown): RoleError {
    return new RoleError(
      `role permissions must be a list of permission keys, got ${String(value)}`,
      "InvalidRolePermissionKeysError",
    );
  }

  static invalidPermissionKey(value: unknown): RoleError {
    return new RoleError(`not a permission key: ${String(value)}`, "InvalidRolePermissionKeyError");
  }

  static invalidMemberCount(value: unknown): RoleError {
    return new RoleError(
      `a member count must be a non-negative integer, got ${String(value)}`,
      "InvalidRoleMemberCountError",
    );
  }

  static systemRoleNotDeletable(name: string): RoleError {
    return new RoleError(
      `${name} is a system role and cannot be deleted`,
      "SystemRoleNotDeletableError",
    );
  }

  static inUse(memberCount: number, name: string): RoleError {
    return new RoleError(
      `${name} is still assigned to ${memberCount} members; reassign them first`,
      "RoleInUseError",
    );
  }
}
