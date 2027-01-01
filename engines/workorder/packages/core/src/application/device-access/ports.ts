import type { OrderId } from "../../domain/index.js";

/** Lo que identifica una clave guardada; el host puede autenticarlo junto con el cifrado. */
export interface SecretContext {
  readonly companyId: string;
  readonly orderId: string;
  readonly itemId: string;
}

/** Cifrado del host (S32): el motor no elige claves ni algoritmos. */
export interface SecretCipher {
  encrypt(plaintext: string, context: SecretContext): Promise<string>;
  decrypt(ciphertext: string, context: SecretContext): Promise<string>;
}

/** Claves de acceso cifradas, una por entrada; borrar es definitivo (R7). */
export interface SecretRepository {
  /** Guarda o reemplaza. */
  save(orderId: OrderId, itemId: string, ciphertext: string): Promise<void>;
  find(orderId: OrderId, itemId: string): Promise<string | null>;
  /** false si no habia ninguna. */
  delete(orderId: OrderId, itemId: string): Promise<boolean>;
}
