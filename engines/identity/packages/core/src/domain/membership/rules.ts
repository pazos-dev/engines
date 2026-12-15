import type { MembershipStatus } from "./dto.js";

/**
 * Transiciones legales de la membresia (D30).
 *
 * Suspender es reversible; dar de baja no. Una transicion que no figura aca es un error de dominio
 * con nombre, no un `if` suelto en el caso de uso.
 */
const TRANSITIONS: Readonly<Record<MembershipStatus, readonly MembershipStatus[]>> = {
  active: ["suspended", "removed"],
  suspended: ["active", "removed"],
  removed: [],
};

const STATUSES: readonly MembershipStatus[] = ["active", "suspended", "removed"];

export class MembershipRules {
  private constructor() {}

  static isStatus(value: unknown): value is MembershipStatus {
    return STATUSES.includes(value as MembershipStatus);
  }

  static canTransition(from: MembershipStatus, to: MembershipStatus): boolean {
    return TRANSITIONS[from].includes(to);
  }

  /**
   * Cupo ocupado (S20, D26): suspender no libera el lugar, solo la baja definitiva lo hace. Evita
   * que una suspension sirva para esquivar el limite del plan.
   */
  static occupiesSeat(status: MembershipStatus): boolean {
    return status !== "removed";
  }
}
