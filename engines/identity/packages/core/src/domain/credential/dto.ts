import type { UserId } from "../shared/value-objects/user-id.js";

/**
 * Algoritmo con el que se produjo el hash guardado (S21, D38).
 *
 * scrypt es el de hoy; `argon2id` existe en el tipo desde el primer dia para que el cambio de
 * algoritmo sea una fila distinta, no un cambio de forma.
 */
export type CredentialAlgorithm = "scrypt" | "argon2id";

export interface CredentialProps {
  /** El usuario dueno de la credencial. Se reusa `UserId`: un usuario tiene una sola credencial. */
  readonly userId: UserId;
  /**
   * El hash que devolvio el hasher, nunca la contrasena.
   *
   * El dominio no hashea ni compara: guarda el string tal como lo produjo el puerto
   * `PasswordHasher` (T8), con sus parametros ya codificados adentro.
   */
  readonly passwordHash: string;
  /** Algoritmo del hash guardado. Ausente vale `scrypt`, que es el de S8. */
  readonly algorithm?: CredentialAlgorithm;
  /** Cuando se guardo este hash. Lo aporta el llamador: el dominio no lee el reloj. */
  readonly updatedAt: Date;
  /**
   * Intentos fallidos acumulados de D34. Ausente vale cero: una credencial recien creada no tiene
   * intentos, aunque la fila los haya sobrevivido al hash que reemplazo.
   */
  readonly failedAttempts?: number;
  /** Hasta cuando la credencial esta bloqueada. Ausente es que no hay bloqueo vigente. */
  readonly lockedUntil?: Date;
}

/**
 * La politica de fuerza bruta que configura el host (S4, D34, A5).
 *
 * Los tres numeros son la unica perilla: cuantos intentos fallidos hacen falta para bloquear, cuanto
 * dura el primer bloqueo y cuanto puede durar como maximo. Vive en el dominio porque la guarda que la
 * valida es una regla de negocio; el host la arma con los valores que su producto necesite.
 */
export interface LockoutPolicy {
  /** Intentos fallidos antes del primer bloqueo. Entero positivo. */
  readonly maxFailedAttempts: number;
  /** Duracion del bloqueo en el intento que alcanza el umbral, en milisegundos. Entero positivo. */
  readonly baseDelayMs: number;
  /** Tope del bloqueo, en milisegundos. Entero positivo y no menor que `baseDelayMs`. */
  readonly maxDelayMs: number;
}

/**
 * El estado persistido de D34 sobre una credencial: las dos columnas, con el reloj del host.
 *
 * Es lo que devuelve `CredentialRepository.recordFailedAttempt` y lo que el adaptador lee al cargar la
 * credencial: el dominio recibe el estado tal como quedo guardado y nunca lo calcula por su cuenta al
 * leer, porque la base es la que decide las carreras entre instancias.
 */
export interface LockoutState {
  readonly failedAttempts: number;
  readonly lockedUntil?: Date;
}
