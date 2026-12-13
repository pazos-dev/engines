import { DomainError } from "../shared/errors/domain-error.js";
import type { MembershipStatus } from "./dto.js";

/**
 * Raiz de los errores de la membresia.
 *
 * Un solo error con constructores nombrados: quien lo atrapa cubre cualquier regla rota del
 * agregado con un import, y cada caso conserva su nombre.
 */
export class MembershipError extends DomainError {
  static cannotTransition(from: MembershipStatus, to: MembershipStatus): MembershipError {
    return new MembershipError(
      `a ${from} membership cannot become ${to}`,
      "MembershipTransitionError",
    );
  }

  static unknownStatus(value: unknown): MembershipError {
    return new MembershipError(
      `unknown membership status ${String(value)}`,
      "UnknownMembershipStatusError",
    );
  }

  static invalidRoleIds(value: unknown): MembershipError {
    return new MembershipError(
      `membership roles must be a list of role ids, got ${String(value)}`,
      "InvalidMembershipRoleIdsError",
    );
  }

  static invalidRoleId(value: unknown): MembershipError {
    return new MembershipError(`not a role id: ${String(value)}`, "InvalidMembershipRoleIdError");
  }
}
