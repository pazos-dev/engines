import type { Session } from "../../domain/session/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { IdentityEvent } from "../shared/index.js";

/**
 * Los `SessionRevoked` de las sesiones que una revocacion masiva tumbo (D36, T3).
 *
 * Se arman desde lo que devolvio el puerto, que es exactamente lo que se escribio: ni una lectura
 * previa ni una suposicion sobre que sesiones habia. No llevan token ni hash (D37).
 */
export function sessionRevokedEvents(
  revoked: readonly Session[],
  occurredAt: number,
): readonly IdentityEvent[] {
  return IdentityEvents.of(
    ...revoked.map((session) =>
      IdentityEvents.sessionRevoked({
        sessionId: session.id.value,
        userId: session.userId.value,
        companyId: session.companyId.value,
        occurredAt,
      }),
    ),
  );
}
