import type { Currency, Money } from "@pazos-dev/money";

import type { ObligationDirection, ObligationKind } from "../../domain/index.js";

export interface PaymentObligationDto {
  readonly id: string;
  readonly invoiceId: string | null;
  readonly noteId: string | null;
  readonly direction: ObligationDirection;
  readonly partyId: string;
  readonly currency: Currency;
  readonly amount: Money;
  readonly dueDate: string;
  readonly kind: ObligationKind;
  readonly sequence: number;
}

export interface ListObligationsQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly invoiceId?: string | undefined;
  readonly noteId?: string | undefined;
  readonly kind?: ObligationKind | undefined;
  readonly direction?: ObligationDirection | undefined;
}
