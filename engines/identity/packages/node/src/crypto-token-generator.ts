import { createHash, randomBytes } from "node:crypto";
import type { IssuedToken, TokenGenerator } from "@pazos-dev/identity-core";

const TOKEN_BYTES = 32;

/**
 * Implementacion de referencia de `TokenGenerator` con `node:crypto`.
 *
 * - `issue` toma 32 bytes (256 bits) de `randomBytes`, el CSPRNG del sistema, y los serializa en
 *   base64url (43 caracteres). No usa reloj, contador ni `IdGenerator`.
 * - `hash` es el digest rapido sha-256 del token en base64url (43 caracteres): determinista, de una
 *   sola via, y con la forma de hash secreto que exige el dominio.
 * - Ninguna funcion imprime el token ni lo devuelve fuera de `issue`.
 */
export class CryptoTokenGenerator implements TokenGenerator {
  async issue(): Promise<IssuedToken> {
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    return { token, tokenHash: digestToken(token) };
  }

  async hash(token: string): Promise<string> {
    return digestToken(token);
  }
}

function digestToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}
