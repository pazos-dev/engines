import { SecretHashRules } from "../shared/rules/secret-hash.js";
import type { CredentialAlgorithm } from "./dto.js";

const ALGORITHMS: readonly CredentialAlgorithm[] = ["scrypt", "argon2id"];

export class CredentialRules {
  private constructor() {}

  static isAlgorithm(value: unknown): value is CredentialAlgorithm {
    return ALGORITHMS.includes(value as CredentialAlgorithm);
  }

  static isPasswordHash(value: unknown): value is string {
    return SecretHashRules.isSecretHash(value);
  }
}
