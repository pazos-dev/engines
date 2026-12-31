import type { LineId } from "../lines/index.js";
import type { AuthorizationDecision } from "./rules.js";

/** Version del alcance sobre la que se decide (R2). */
export interface AuthorizedLineDto {
  readonly lineId: string;
  readonly revision: number;
}

export interface AuthorizedLine {
  readonly lineId: LineId;
  readonly revision: number;
}

/** Revisiones que nacen autorizadas en una orden interna. */
export interface InternalAuthorizationDto {
  readonly id: string;
  readonly orderId: string;
  readonly lines: readonly AuthorizedLineDto[];
  readonly at: Date;
  readonly actorId: string;
}

/** Decision del lado cliente; la referencia al presupuesto es opaca y sin importes (S22). */
export interface CustomerDecisionDto extends InternalAuthorizationDto {
  readonly decision: AuthorizationDecision;
  readonly decidedBy: string;
  readonly channel: string;
  readonly quoteRef?: string;
  readonly reason?: string;
}
