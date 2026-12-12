import type { UserStatus } from "./dto.js";

/**
 * Transiciones legales del usuario (D30).
 *
 * Suspender es reversible; borrar no. Una transicion que no figura aca es un error de dominio con
 * nombre, no un `if` suelto en el caso de uso.
 */
const TRANSITIONS: Readonly<Record<UserStatus, readonly UserStatus[]>> = {
  active: ["suspended", "deleted"],
  suspended: ["active", "deleted"],
  deleted: [],
};

const STATUSES: readonly UserStatus[] = ["active", "suspended", "deleted"];

export class UserRules {
  private constructor() {}

  static isStatus(value: unknown): value is UserStatus {
    return STATUSES.includes(value as UserStatus);
  }

  static canTransition(from: UserStatus, to: UserStatus): boolean {
    return TRANSITIONS[from].includes(to);
  }
}
