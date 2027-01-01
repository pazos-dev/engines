import { OrderId } from "../orders/value-objects/order-id.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { AuthorizedLine, CustomerDecisionDto, InternalAuthorizationDto } from "./dto.js";
import { AuthorizationError } from "./errors.js";
import { AUTHORIZATION_DECISIONS, AuthorizationRules } from "./rules.js";
import type { AuthorizationDecision, AuthorizationSource } from "./rules.js";
import { AuthorizationId } from "./value-objects/authorization-id.js";

interface CustomerContent {
  readonly decidedBy: string;
  readonly channel: string;
  readonly quoteRef: string | undefined;
  readonly reason: string | undefined;
}

/** Autorizacion o rechazo inmutable de pares (linea, revision); nunca se corrige ni se borra. */
export class Authorization {
  readonly id: AuthorizationId;
  readonly orderId: OrderId;
  readonly source: AuthorizationSource;
  readonly decision: AuthorizationDecision;
  readonly lines: readonly AuthorizedLine[];
  /** Quien registro el hecho en el backend. */
  readonly actorId: string;
  /** Quien decidio del lado cliente; una autorizacion interna no lo tiene, ni medio. */
  readonly decidedBy: string | undefined;
  readonly channel: string | undefined;
  readonly quoteRef: string | undefined;
  readonly reason: string | undefined;
  readonly #at: Date;

  private constructor(
    dto: InternalAuthorizationDto,
    source: AuthorizationSource,
    decision: AuthorizationDecision,
    content: CustomerContent | undefined,
  ) {
    this.id = new AuthorizationId(dto.id);
    this.orderId = new OrderId(dto.orderId);
    this.source = source;
    this.decision = decision;
    this.lines = AuthorizationRules.requireLines(dto.lines);
    this.actorId = AuthorizationRules.requireText(dto.actorId);
    this.decidedBy = content?.decidedBy;
    this.channel = content?.channel;
    this.quoteRef = content?.quoteRef;
    this.reason = content?.reason;
    this.#at = InstantRules.requireInstant(dto.at, () => AuthorizationError.invalidInstant());
    Object.freeze(this);
  }

  static decide(dto: CustomerDecisionDto): Authorization {
    const { decision, quoteRef, reason } = dto;
    if (!AUTHORIZATION_DECISIONS.includes(decision)) throw AuthorizationError.invalid();
    return new Authorization(dto, "customer", decision, {
      decidedBy: AuthorizationRules.requireText(dto.decidedBy),
      channel: AuthorizationRules.requireText(dto.channel),
      quoteRef: quoteRef === undefined ? undefined : AuthorizationRules.requireText(quoteRef),
      // El rechazo exige motivo; en una aprobacion es opcional, pero no se descarta.
      reason:
        decision === "approved" && reason === undefined
          ? undefined
          : TextRules.requireText(reason, () => AuthorizationError.reasonRequired()),
    });
  }

  static internal(dto: InternalAuthorizationDto): Authorization {
    return new Authorization(dto, "internal", "approved", undefined);
  }

  get at(): Date {
    return new Date(this.#at.getTime());
  }
}
