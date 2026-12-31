import type { Authorization } from "../../domain/index.js";
import type { AuthorizationDto } from "./dto.js";

export function authorizationToDto(authorization: Authorization): AuthorizationDto {
  const { decidedBy, channel, quoteRef, reason } = authorization;
  return {
    id: authorization.id.value,
    orderId: authorization.orderId.value,
    source: authorization.source,
    decision: authorization.decision,
    lines: authorization.lines.map(({ lineId, revision }) => ({ lineId: lineId.value, revision })),
    actorId: authorization.actorId,
    at: authorization.at.toISOString(),
    ...(decidedBy === undefined ? {} : { decidedBy }),
    ...(channel === undefined ? {} : { channel }),
    ...(quoteRef === undefined ? {} : { quoteRef }),
    ...(reason === undefined ? {} : { reason }),
  };
}
