import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { UserId } from "../shared/value-objects/user-id.js";
import type { CredentialAlgorithm, CredentialProps, LockoutState } from "./dto.js";
import { CredentialError } from "./errors.js";
import { CredentialRules } from "./rules.js";

/**
 * La contrasena de un usuario, ya hasheada (S8, S21, D38).
 *
 * El dominio no hashea, no compara y no conoce la contrasena: guarda el resultado del hasher con el
 * algoritmo que lo produjo. Por eso no hay un metodo `verify`: la comparacion de tiempo constante es
 * del puerto `PasswordHasher` (T8), que es quien tiene los parametros.
 *
 * Las columnas de D34 —`failedAttempts` y `lockedUntil`— viajan con la credencial porque son de su
 * fila: el caso de uso necesita ver el bloqueo antes de pagar el KDF y no puede pedir dos lecturas
 * para decidir una vez. El agregado las valida y las expone, pero no las mueve: quien escribe el
 * contador es el puerto `CredentialRepository` con una sola sentencia atomica, y aca solo se rearma
 * la copia para los dobles de prueba (S4).
 */
export class Credential {
  readonly userId: UserId;
  readonly passwordHash: string;
  readonly algorithm: CredentialAlgorithm;
  readonly #updatedAt: number;
  readonly #failedAttempts: number;
  readonly #lockedUntil: number | undefined;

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

    const failedAttempts = props.failedAttempts === undefined ? 0 : props.failedAttempts;

    if (!CredentialRules.isFailedAttempts(failedAttempts)) {
      throw CredentialError.invalidFailedAttempts(failedAttempts);
    }

    if (props.lockedUntil !== undefined && !InstantRules.isInstant(props.lockedUntil)) {
      throw CredentialError.invalidInstant("lockedUntil", props.lockedUntil);
    }

    this.userId = props.userId;
    this.passwordHash = TextRules.normalizeText(props.passwordHash);
    this.algorithm = algorithm;
    // El instante, no el `Date` recibido: `Object.freeze` no congela un `Date` y quien lo paso
    // podria mover la fecha de actualizacion por detras.
    this.#updatedAt = props.updatedAt.getTime();
    this.#failedAttempts = failedAttempts;
    this.#lockedUntil = props.lockedUntil?.getTime();
    Object.freeze(this);
  }

  /** El instante del ultimo guardado, como copia. */
  get updatedAt(): Date {
    return new Date(this.#updatedAt);
  }

  /** Intentos fallidos acumulados de D34. */
  get failedAttempts(): number {
    return this.#failedAttempts;
  }

  /** Hasta cuando dura el bloqueo, como copia; `undefined` si no hay ninguno. */
  get lockedUntil(): Date | undefined {
    return this.#lockedUntil === undefined ? undefined : new Date(this.#lockedUntil);
  }

  get isScrypt(): boolean {
    return this.algorithm === "scrypt";
  }

  /**
   * Si el contador tiene algo que reiniciar: un intento fallido o un bloqueo, vigente o vencido.
   *
   * Un login exitoso llama `resetLockout` solo cuando esto es cierto: con el contador en cero no hay
   * nada que escribir y la fila no se toca de mas (S4).
   */
  get hasLockoutState(): boolean {
    return this.#failedAttempts > 0 || this.#lockedUntil !== undefined;
  }

  /**
   * Si la credencial esta bloqueada en `now` (S4, D34).
   *
   * El borde es exclusivo: llegado `lockedUntil`, el bloqueo termino. El dominio no lee el reloj; el
   * instante lo aporta el caso de uso.
   */
  isLockedAt(now: Date): boolean {
    if (!InstantRules.isInstant(now)) {
      throw CredentialError.invalidInstant("now", now);
    }

    return this.#lockedUntil !== undefined && this.#lockedUntil > now.getTime();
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
   * delega en el: un hash inutilizable no entra por aca tampoco. El estado de D34 se conserva: cambiar
   * el hash no es reiniciar el contador de fuerza bruta, y ese reinicio es una decision del caso de
   * uso con su propio metodo del puerto.
   */
  withHash(algorithm: CredentialAlgorithm, hash: string, now: Date): Credential {
    return new Credential({
      userId: this.userId,
      passwordHash: hash,
      algorithm,
      updatedAt: now,
      failedAttempts: this.#failedAttempts,
      ...(this.#lockedUntil === undefined ? {} : { lockedUntil: new Date(this.#lockedUntil) }),
    });
  }

  /**
   * La copia con el estado de D34 que quedo en la base.
   *
   * El contador se escribe con una sola sentencia en el adaptador; esto solo lo refleja en la copia
   * que tienen los dobles de prueba y el propio caso de uso.
   */
  withLockoutState(state: LockoutState): Credential {
    return new Credential({
      userId: this.userId,
      passwordHash: this.passwordHash,
      algorithm: this.algorithm,
      updatedAt: this.updatedAt,
      failedAttempts: state.failedAttempts,
      ...(state.lockedUntil === undefined ? {} : { lockedUntil: state.lockedUntil }),
    });
  }
}
