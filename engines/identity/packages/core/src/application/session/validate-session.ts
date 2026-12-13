import type { Session } from "../../domain/session/index.js";
import type { Clock, TokenGenerator } from "../shared/index.js";
import { SessionValidationError } from "./errors.js";
import type { SessionRepository } from "./ports.js";

/** Lo que trae el request: el token crudo, tal como lo mando el portador. */
export interface ValidateSessionInput {
  readonly token: string;
}

/**
 * La sesion que quedo validada.
 *
 * Objeto propio y no la entidad suelta, por la misma razon que en el alta: lo que el host necesita
 * agregar despues (la compania activa, un permiso, un evento) entra sin romper la firma.
 */
export interface SessionValidationResult {
  readonly session: Session;
}

/**
 * Validacion de una sesion a partir del token que presenta el portador (S1, S7, D39).
 *
 * El caso de uso no compara secretos: hashea el token con el puerto, busca por ese hash y le
 * pregunta al agregado si sigue sirviendo. La comparacion en tiempo constante vive en el hasher y
 * en el adaptador; aca no hay ningun `===` sobre un secreto.
 *
 * El tiempo lo aporta `Clock`. `ValidateSession` no llama `Date.now()` ni acepta una fecha del
 * llamador: si la aceptara, cualquiera podria validar una sesion vencida pasando un instante
 * conveniente, y el control del vencimiento dejaria de existir.
 *
 * El orden de los desenlaces es deliberado: revocada gana sobre vencida, porque una sesion revocada
 * no esta vencida, esta revocada, y esa es la respuesta honesta en cualquier instante.
 */
export class ValidateSession {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: ValidateSessionInput,
  ): Promise<SessionValidationResult> {
    const token = ValidateSession.plainToken(input.token);

    // Se busca por hash y nunca por el token crudo: el crudo no viaja por ningun puerto (D39).
    const tokenHash = await tokens.hash(token);
    const session = await sessions.findByTokenHash(tokenHash);

    if (session === null) {
      throw SessionValidationError.unknownToken();
    }

    const revokedAt = session.revokedAt;
    if (revokedAt !== undefined) {
      throw SessionValidationError.revoked(revokedAt);
    }

    // `isActiveAt` es la pregunta del agregado: cubre la ventana y el tope absoluto de la cadena.
    // Reimplementar la comparacion aca seria tener dos reglas de vencimiento.
    const now = clock.now();
    if (!session.isActiveAt(now)) {
      throw SessionValidationError.expired(now);
    }

    return { session };
  }

  /**
   * El token que se va a hashear, sin tocarlo.
   *
   * Ausente y presente-pero-invalido son dos errores distintos (L13), y ninguno se convierte en una
   * busqueda: un token vacio normalizado a nada buscaria la sesion equivocada. Un token no se
   * recorta —el formato lo decide el generador— ni se compara con nada aca.
   */
  private static plainToken(value: string | undefined): string {
    if (value === undefined) {
      throw SessionValidationError.missingToken();
    }

    if (typeof value !== "string" || value.trim() === "") {
      throw SessionValidationError.invalidToken();
    }

    return value;
  }
}
