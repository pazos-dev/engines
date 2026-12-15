import type { Session } from "../../domain/session/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, IdentityEvent } from "../shared/index.js";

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

/** Los rastros de auditoria de las revocaciones masivas, adentro de la transaccion que las hizo (A6). */
export async function recordSessionRevocations(
  audit: AuditWriter | undefined,
  revoked: readonly Session[],
  occurredAt: number,
  correlationId?: string,
  actorUserId?: string,
): Promise<void> {
  if (audit === undefined) {
    return;
  }

  for (const session of revoked) {
    await audit.record(
      AuditEntry.accepted({
        action: "session.revoked",
        resourceType: "session",
        resourceId: session.id.value,
        occurredAt,
        companyId: session.companyId.value,
        actorUserId,
        correlationId,
      }),
    );
  }
}
