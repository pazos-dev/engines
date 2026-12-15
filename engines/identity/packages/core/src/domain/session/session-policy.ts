import { SessionError } from "./errors.js";
import type { SessionPolicy } from "./dto.js";

/**
 * La politica de sesiones vivas por defecto (S22, A16).
 *
 * Mantiene el comportamiento de siempre: una sola sesion viva por usuario y el login nuevo revoca la
 * anterior. El host la cambia para permitir dos o tres dispositivos a la vez.
 */
export const DEFAULT_SESSION_POLICY: SessionPolicy = Object.freeze({
  maxActiveSessionsPerUser: 1,
  onLimit: "revoke-oldest",
});

const ON_LIMIT_VALUES: readonly unknown[] = ["revoke-oldest", "reject"];

/**
 * Las reglas de la politica de sesiones concurrentes (S22, A16).
 *
 * La guarda recibe `unknown` porque del host puede llegar cualquier cosa: un tope cero o fraccionado
 * dejaria el login sin lugar o con un comportamiento imposible de razonar.
 */
export class SessionPolicyRules {
  private constructor() {}

  static assertValid(policy: unknown): void {
    if (!SessionPolicyRules.isPolicyShape(policy)) {
      throw SessionError.invalidSessionPolicy(
        "must be an object with maxActiveSessionsPerUser and onLimit",
        policy,
      );
    }

    const { maxActiveSessionsPerUser, onLimit } = policy;

    if (
      typeof maxActiveSessionsPerUser !== "number" ||
      !Number.isInteger(maxActiveSessionsPerUser) ||
      maxActiveSessionsPerUser < 1
    ) {
      throw SessionError.invalidSessionPolicy(
        "maxActiveSessionsPerUser must be an integer greater than or equal to 1",
        maxActiveSessionsPerUser,
      );
    }

    if (!ON_LIMIT_VALUES.includes(onLimit)) {
      throw SessionError.invalidSessionPolicy(
        'onLimit must be "revoke-oldest" or "reject"',
        onLimit,
      );
    }
  }

  private static isPolicyShape(value: unknown): value is Partial<SessionPolicy> {
    return typeof value === "object" && value !== null;
  }
}
