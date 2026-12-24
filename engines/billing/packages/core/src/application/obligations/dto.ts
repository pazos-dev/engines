import type { Currency, Money } from "@pazos-dev/money";

import type { ObligationDirection, ObligationKind } from "../../domain/index.js";

export interface PaymentObligationDto {
  readonly id: string;
  readonly invoiceId: string;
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
  readonly direction?: ObligationDirection | undefined;
}
