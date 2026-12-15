import { SecretHashRules } from "../shared/rules/secret-hash.js";
import type { CredentialAlgorithm } from "./dto.js";

const ALGORITHMS: readonly CredentialAlgorithm[] = ["scrypt", "argon2id"];

/** Tope de la contrasena en texto plano, igual al de la implementacion de referencia (S5, T23). */
export const MAX_PLAIN_PASSWORD_LENGTH = 512;

export class CredentialRules {
  private constructor() {}

  static isAlgorithm(value: unknown): value is CredentialAlgorithm {
    return ALGORITHMS.includes(value as CredentialAlgorithm);
  }

  static isPasswordHash(value: unknown): value is string {
    return SecretHashRules.isSecretHash(value);
  }

  /** Una contrasena dentro del tope que el hasher de referencia acepta (T23). */
  static isWithinPlainPasswordLength(value: string): boolean {
    return value.length <= MAX_PLAIN_PASSWORD_LENGTH;
  }

  /** El contador de D34: un entero que nunca baja en la fila, y por eso jamas es negativo. */
  static isFailedAttempts(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }
}
