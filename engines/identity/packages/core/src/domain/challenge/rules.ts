import { SecretHashRules } from "../shared/rules/secret-hash.js";
import type { ChallengePurpose } from "./dto.js";

const PURPOSES: readonly ChallengePurpose[] = ["verify_email", "reset_password"];

export class ChallengeRules {
  private constructor() {}

  static isPurpose(value: unknown): value is ChallengePurpose {
    return PURPOSES.includes(value as ChallengePurpose);
  }

  static isTokenHash(value: unknown): value is string {
    return SecretHashRules.isSecretHash(value);
  }
}
