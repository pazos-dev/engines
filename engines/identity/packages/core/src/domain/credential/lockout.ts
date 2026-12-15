import { InstantRules } from "../shared/rules/instant.js";
import type { LockoutPolicy, LockoutState } from "./dto.js";
import { CredentialError } from "./errors.js";

/**
 * La politica de fuerza bruta de D34 cuando el host no configura otra (S4, A5).
 *
 * Cinco intentos fallidos antes de bloquear, un minuto de bloqueo en el umbral y una hora de tope. El
 * tope no es decorativo: sin el, el bloqueo creceria sin limite y unos pocos intentos maliciosos
 * dejarian la cuenta fuera de servicio para siempre, que es la denegacion de servicio que S4 pide
 * evitar. Los tres numeros son del host: esta constante es solo el punto de partida documentado.
 */
export const DEFAULT_LOCKOUT_POLICY: LockoutPolicy = Object.freeze({
  maxFailedAttempts: 5,
  baseDelayMs: 60_000,
  maxDelayMs: 3_600_000,
});

/**
 * Tope del exponente del retroceso progresivo.
 *
 * Con 32 el retraso ya paso cualquier `maxDelayMs` razonable, y el tope evita que un contador absurdo
 * —una fila vieja, un error de carga— pida `power(2, 100000)` en la base o `2 ** 100000` en memoria.
 * El adaptador de PostgreSQL usa el mismo numero en su SQL.
 */
export const LOCKOUT_MAX_BACKOFF_EXPONENT = 32;

/**
 * Las reglas de D34 que no son de almacenamiento (S4, D34, A5).
 *
 * Aca vive **una** formula: `locked_until = now + min(baseDelayMs * 2^(attempts - maxFailedAttempts),
 * maxDelayMs)` una vez que los intentos llegan al umbral. Un intento durante un bloqueo vigente cuenta
 * pero **no** extiende el bloqueo, asi que martillar la cuenta no la bloquea para siempre. El exito la
 * reinicia por completo, y eso lo decide el caso de uso (ver `Login`).
 *
 * El dominio no lee el reloj ni guarda nada: recibe el estado, el instante y la politica, y devuelve el
 * estado nuevo. Que el adaptador tenga que escribir la misma formula en SQL es la razon por la que el
 * contrato de `CredentialRepository.recordFailedAttempt` devuelve el estado que quedo guardado.
 */
export class LockoutRules {
  private constructor() {}

  /**
   * Valida la politica que llego del host.
   *
   * Los tres numeros son milisegundos o intentos: enteros positivos, y un tope que no puede quedar por
   * debajo del retraso base. Un `maxDelayMs` menor recortaria todos los bloqueos al mismo valor y
   * dejaria la progresion sin efecto. La guarda recibe `unknown` porque del host puede llegar
   * cualquier cosa; sin esto, un cero o un `NaN` se convertiria en un bloqueo de duracion absurda.
   */
  static assertValid(policy: unknown): void {
    if (!LockoutRules.isPolicyShape(policy)) {
      throw CredentialError.invalidLockoutPolicy(
        "must be an object with maxFailedAttempts, baseDelayMs and maxDelayMs",
        policy,
      );
    }

    const { maxFailedAttempts, baseDelayMs, maxDelayMs } = policy;

    if (!LockoutRules.isPositiveInteger(maxFailedAttempts)) {
      throw CredentialError.invalidLockoutPolicy(
        "maxFailedAttempts must be a positive integer",
        maxFailedAttempts,
      );
    }

    if (!LockoutRules.isPositiveInteger(baseDelayMs)) {
      throw CredentialError.invalidLockoutPolicy(
        "baseDelayMs must be a positive integer",
        baseDelayMs,
      );
    }

    if (!LockoutRules.isPositiveInteger(maxDelayMs)) {
      throw CredentialError.invalidLockoutPolicy(
        "maxDelayMs must be a positive integer",
        maxDelayMs,
      );
    }

    if (maxDelayMs < baseDelayMs) {
      throw CredentialError.invalidLockoutPolicy(
        `maxDelayMs (${maxDelayMs}) must not be smaller than baseDelayMs (${baseDelayMs})`,
        maxDelayMs,
      );
    }
  }

  /**
   * El retraso que la politica aplica para ese contador, ya recortado por el tope.
   *
   * Por debajo del umbral devuelve el retraso base, que `nextState` no usa porque ahi no hay bloqueo:
   * el numero solo tiene sentido junto con la regla.
   */
  static delayMsFor(policy: LockoutPolicy, failedAttempts: number): number {
    const exponent = Math.min(
      Math.max(failedAttempts - policy.maxFailedAttempts, 0),
      LOCKOUT_MAX_BACKOFF_EXPONENT,
    );

    return Math.min(policy.baseDelayMs * 2 ** exponent, policy.maxDelayMs);
  }

  /** Si el estado guardado esta bloqueado en `now`. El borde es exclusivo: vencido, no bloquea. */
  static isLockedAt(state: LockoutState, now: Date): boolean {
    if (!InstantRules.isInstant(now)) {
      throw CredentialError.invalidInstant("now", now);
    }

    return state.lockedUntil !== undefined && state.lockedUntil.getTime() > now.getTime();
  }

  /**
   * El estado que queda despues de un intento fallido.
   *
   * El orden de los tres casos es la regla: un bloqueo vigente se conserva intacto, un contador que
   * todavia no llega al umbral no bloquea, y el que lo alcanza fija el bloqueo con el retraso que le
   * toca segun cuantos intentos lleva. Un bloqueo vencido no se conserva: se recalcula, o la cuenta
   * quedaria bloqueada para siempre por un valor viejo.
   */
  static nextState(policy: LockoutPolicy, state: LockoutState, now: Date): LockoutState {
    if (!InstantRules.isInstant(now)) {
      throw CredentialError.invalidInstant("now", now);
    }

    const failedAttempts = state.failedAttempts + 1;

    if (state.lockedUntil !== undefined && state.lockedUntil.getTime() > now.getTime()) {
      return { failedAttempts, lockedUntil: state.lockedUntil };
    }

    if (failedAttempts < policy.maxFailedAttempts) {
      return { failedAttempts };
    }

    return {
      failedAttempts,
      lockedUntil: new Date(now.getTime() + LockoutRules.delayMsFor(policy, failedAttempts)),
    };
  }

  private static isPolicyShape(value: unknown): value is Partial<LockoutPolicy> {
    return typeof value === "object" && value !== null;
  }

  private static isPositiveInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value > 0;
  }
}
