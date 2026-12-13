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
}
