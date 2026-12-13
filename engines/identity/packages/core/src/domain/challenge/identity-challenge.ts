import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { ChallengePurpose, IdentityChallengeProps } from "./dto.js";
import { IdentityChallengeError } from "./errors.js";
import { ChallengeRules } from "./rules.js";

/**
 * Un desafio de identidad: verificar el correo o recuperar la contrasena (D31).
 *
 * Es de un solo uso y no conoce ni el token, ni el correo, ni el transporte: el token crudo viaja
 * por fuera del dominio y aca solo queda su hash (D32). Comparte forma con la invitacion —secreto
 * bearer hasheado, vencimiento que fija el llamador, inmutable— y no comparte logica con ella.
 */
export class IdentityChallenge {
  readonly tokenHash: string;
  readonly purpose: ChallengePurpose;
  readonly #expiresAt: number;
  readonly #consumedAt: number | undefined;

  constructor(props: IdentityChallengeProps) {
    if (!ChallengeRules.isPurpose(props.purpose)) {
      throw IdentityChallengeError.unknownPurpose(props.purpose);
    }

    if (!ChallengeRules.isTokenHash(props.tokenHash)) {
      throw IdentityChallengeError.invalidTokenHash();
    }

    if (!InstantRules.isInstant(props.expiresAt)) {
      throw IdentityChallengeError.invalidInstant("expiresAt", props.expiresAt);
    }

    // Ausente es sin usar. Presente pero invalido —`null` incluido— no puede pasar por sin usar.
    if (props.consumedAt !== undefined && !InstantRules.isInstant(props.consumedAt)) {
      throw IdentityChallengeError.invalidInstant("consumedAt", props.consumedAt);
    }

    this.tokenHash = TextRules.normalizeText(props.tokenHash);
    this.purpose = props.purpose;
    this.#expiresAt = props.expiresAt.getTime();
    this.#consumedAt = props.consumedAt === undefined ? undefined : props.consumedAt.getTime();
    Object.freeze(this);
  }

  /** El vencimiento guardado, como copia. */
  get expiresAt(): Date {
    return new Date(this.#expiresAt);
  }

  get consumedAt(): Date | undefined {
    return this.#consumedAt === undefined ? undefined : new Date(this.#consumedAt);
  }

  get isConsumed(): boolean {
    return this.#consumedAt !== undefined;
  }

  /** Si todavia se puede usar en `now`: sin usar y antes del vencimiento, que incluye el instante. */
  isConsumableAt(now: Date): boolean {
    IdentityChallenge.assertInstant("now", now);

    return !this.isConsumed && now.getTime() < this.#expiresAt;
  }

  /**
   * Usar el desafio una sola vez, para el proposito que el caso de uso espera.
   *
   * El proposito se pide en el argumento y no se deduce: un token de recuperacion presentado como
   * verificacion de correo es un error con nombre, no un consumo. Se mira primero el estado del
   * objeto —revocar y consumir son hechos— y despues el reloj, igual que en `Invitation`.
   */
  consume(now: Date, purpose: ChallengePurpose): IdentityChallenge {
    IdentityChallenge.assertInstant("now", now);

    if (!ChallengeRules.isPurpose(purpose)) {
      throw IdentityChallengeError.unknownPurpose(purpose);
    }

    if (purpose !== this.purpose) {
      throw IdentityChallengeError.purposeMismatch(this.purpose, purpose);
    }

    if (this.#consumedAt !== undefined) {
      throw IdentityChallengeError.alreadyConsumed(new Date(this.#consumedAt));
    }

    if (now.getTime() >= this.#expiresAt) {
      throw IdentityChallengeError.expired(this.expiresAt);
    }

    return new IdentityChallenge({
      tokenHash: this.tokenHash,
      purpose: this.purpose,
      expiresAt: this.expiresAt,
      consumedAt: new Date(now.getTime()),
    });
  }

  private static assertInstant(field: string, value: unknown): void {
    if (!InstantRules.isInstant(value)) {
      throw IdentityChallengeError.invalidInstant(field, value);
    }
  }
}
