import { SESSION_MAX_LIFETIME_MS } from "../shared/rules/parameters.js";
import { SecretHashRules } from "../shared/rules/secret-hash.js";
import { TextRules } from "../shared/rules/text.js";

/** Tope de la etiqueta opaca de dispositivo (S22, A16). */
export const MAX_SESSION_DEVICE_LABEL_LENGTH = 100;

export class SessionRules {
  private constructor() {}

  static isTokenHash(value: unknown): value is string {
    return SecretHashRules.isSecretHash(value);
  }

  static isDeviceLabel(value: unknown): value is string {
    if (!TextRules.isNonEmptyText(value)) {
      return false;
    }

    return TextRules.isWithinLength(
      TextRules.normalizeText(value),
      MAX_SESSION_DEVICE_LABEL_LENGTH,
    );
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

  /**
   * Si una cadena emitida en `issuedAt` no vive mas alla del tope de D13 (S16).
   *
   * Se mide en milisegundos porque asi los guarda la sesion. Es una regla de **emision**: el
   * constructor la exige y `rehydrate` la saltea, porque una fila escrita antes de la regla tiene
   * que seguir cargando.
   */
  static isLifetimeWithinCap(issuedAtMs: number, absoluteExpiresAtMs: number): boolean {
    return absoluteExpiresAtMs - issuedAtMs <= SESSION_MAX_LIFETIME_MS;
  }
}
