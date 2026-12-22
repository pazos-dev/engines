import type { PaymentObligation } from "../../domain/index.js";
import type { PaymentObligationDto } from "./dto.js";

export function toPaymentObligationDto(obligation: PaymentObligation): PaymentObligationDto {
  return Object.freeze({
    id: obligation.id,
    invoiceId: obligation.invoiceId,
    noteId: obligation.noteId,
    direction: obligation.direction,
    partyId: obligation.partyId,
    currency: obligation.currency,
    amount: obligation.amount,
    dueDate: obligation.dueDate,
    kind: obligation.kind,
    sequence: obligation.sequence,
  });
}
