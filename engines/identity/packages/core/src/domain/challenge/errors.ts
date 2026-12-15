import { DomainError } from "../shared/errors/domain-error.js";
import { SECRET_HASH_MAX_LENGTH, SECRET_HASH_MIN_LENGTH } from "../shared/rules/secret-hash.js";
import type { ChallengePurpose } from "./dto.js";

/**
 * Raiz de los errores del desafio de identidad.
 *
 * Un solo error con constructores nombrados. Ninguno recibe el token ni su hash: es un secreto
 * bearer que viaja por correo (D32).
 */
export class IdentityChallengeError extends DomainError {
  static unknownPurpose(value: unknown): IdentityChallengeError {
    return new IdentityChallengeError(
      `unknown challenge purpose ${String(value)}`,
      "UnknownChallengePurposeError",
    );
  }

  static purposeMismatch(
    expected: ChallengePurpose,
    actual: ChallengePurpose,
  ): IdentityChallengeError {
    return new IdentityChallengeError(
      `the challenge was issued for ${expected}, not for ${actual}`,
      "ChallengePurposeMismatchError",
    );
  }

  static alreadyConsumed(consumedAt: Date): IdentityChallengeError {
    return new IdentityChallengeError(
      `the challenge was already consumed at ${consumedAt.toISOString()}`,
      "ChallengeAlreadyConsumedError",
    );
  }

  static expired(expiresAt: Date): IdentityChallengeError {
    return new IdentityChallengeError(
      `the challenge expired at ${expiresAt.toISOString()}`,
      "ChallengeExpiredError",
    );
  }

  static invalidInstant(field: string, value: unknown): IdentityChallengeError {
    return new IdentityChallengeError(
      `challenge ${field} must be a valid date, got ${String(value)}`,
      "InvalidChallengeInstantError",
    );
  }

  static invalidTokenHash(): IdentityChallengeError {
    return new IdentityChallengeError(
      `a token hash must be ${SECRET_HASH_MIN_LENGTH} to ${SECRET_HASH_MAX_LENGTH} characters of text without whitespace`,
      "InvalidChallengeTokenHashError",
    );
  }
}
