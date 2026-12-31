import type {
  AuthorizationDecision,
  AuthorizationSource,
  AuthorizedLineDto,
} from "../../domain/index.js";
import type { OrderChangeInput } from "../orders/dto.js";

export type AuthorizeLinesInput = OrderChangeInput & {
  readonly decidedBy: string;
  readonly channel: string;
  readonly lines: readonly AuthorizedLineDto[];
  readonly quoteRef?: string;
};

export type RejectLinesInput = AuthorizeLinesInput & { readonly reason: string };

export interface AuthorizationDto {
  readonly id: string;
  readonly orderId: string;
  readonly source: AuthorizationSource;
  readonly decision: AuthorizationDecision;
  readonly lines: readonly AuthorizedLineDto[];
  readonly actorId: string;
  readonly at: string;
  readonly decidedBy?: string;
  readonly channel?: string;
  readonly quoteRef?: string;
  readonly reason?: string;
}
