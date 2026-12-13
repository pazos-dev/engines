import { SecretHashRules } from "../shared/rules/secret-hash.js";

export class SessionRules {
  private constructor() {}

  static isTokenHash(value: unknown): value is string {
    return SecretHashRules.isSecretHash(value);
  }

  /**
   * Una ventana que termina antes de empezar no es una sesion: es una fila rota. Se exige que los
   * dos finales caigan despues de la emision, pero **no** que `expiresAt` no pase el tope absoluto:
   * una fila asi puede llegar de la base y el tope tiene que ganarle igual (ver `isActiveAt`).
   */
  static isWindow(issuedAt: Date, expiresAt: Date, absoluteExpiresAt: Date): boolean {
    return (
      expiresAt.getTime() > issuedAt.getTime() && absoluteExpiresAt.getTime() > issuedAt.getTime()
    );
  }
}
