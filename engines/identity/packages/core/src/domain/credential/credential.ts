import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { UserId } from "../shared/value-objects/user-id.js";
import type { CredentialAlgorithm, CredentialProps } from "./dto.js";
import { CredentialError } from "./errors.js";
import { CredentialRules } from "./rules.js";

/**
 * La contrasena de un usuario, ya hasheada (S8, S21, D38).
 *
 * El dominio no hashea, no compara y no conoce la contrasena: guarda el resultado del hasher con el
 * algoritmo que lo produjo. Por eso no hay un metodo `verify`: la comparacion de tiempo constante es
 * del puerto `PasswordHasher` (T8), que es quien tiene los parametros.
 */
export class Credential {
  readonly userId: UserId;
  readonly passwordHash: string;
  readonly algorithm: CredentialAlgorithm;
  readonly #updatedAt: number;

  constructor(props: CredentialProps) {
    // Un algoritmo ausente se completa con scrypt, que es el de hoy (S8). Uno presente pero
    // invalido, `null` incluido, no se convierte en el default.
    const algorithm = props.algorithm === undefined ? "scrypt" : props.algorithm;

    if (!CredentialRules.isAlgorithm(algorithm)) {
      throw CredentialError.unknownAlgorithm(algorithm);
    }

    if (!CredentialRules.isPasswordHash(props.passwordHash)) {
      throw CredentialError.invalidPasswordHash();
    }

    if (!InstantRules.isInstant(props.updatedAt)) {
      throw CredentialError.invalidInstant("updatedAt", props.updatedAt);
    }

    this.userId = props.userId;
    this.passwordHash = TextRules.normalizeText(props.passwordHash);
    this.algorithm = algorithm;
    // El instante, no el `Date` recibido: `Object.freeze` no congela un `Date` y quien lo paso
    // podria mover la fecha de actualizacion por detras.
    this.#updatedAt = props.updatedAt.getTime();
    Object.freeze(this);
  }

  /** El instante del ultimo guardado, como copia. */
  get updatedAt(): Date {
    return new Date(this.#updatedAt);
  }

  get isScrypt(): boolean {
    return this.algorithm === "scrypt";
  }

  /**
   * Si el hash guardado hay que rehacerlo porque el hasher de hoy produce otro algoritmo (D38).
   *
   * Los parametros no se comparan aca: viajan adentro del string, asi que solo el puerto sabe si un
   * hash es de scrypt con los parametros de hoy. Esta pregunta es la parte que el dominio si puede
   * contestar, y por eso un algoritmo desconocido es un error y no un `true`.
   */
  needsRehash(algorithm: CredentialAlgorithm): boolean {
    if (!CredentialRules.isAlgorithm(algorithm)) {
      throw CredentialError.unknownAlgorithm(algorithm);
    }

    return this.algorithm !== algorithm;
  }

  /**
   * La migracion perezosa de D38: re-hashear al entrar y devolver una credencial nueva.
   *
   * No muta nada —el original queda como estaba— y no valida distinto que el constructor, porque
   * delega en el: un hash inutilizable no entra por aca tampoco.
   */
  withHash(algorithm: CredentialAlgorithm, hash: string, now: Date): Credential {
    return new Credential({
      userId: this.userId,
      passwordHash: hash,
      algorithm,
      updatedAt: now,
    });
  }
}
