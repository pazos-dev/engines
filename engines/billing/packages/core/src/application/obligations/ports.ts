import type { ObligationDirection, ObligationKind, PaymentObligation } from "../../domain/index.js";

export interface ObligationFilter {
  readonly invoiceId?: string | undefined;
  readonly noteId?: string | undefined;
  readonly kind?: ObligationKind | undefined;
  readonly direction?: ObligationDirection | undefined;
}

/** Lectura de obligaciones por empresa del ambito; la ausencia es lista vacia. */
export interface ObligationReader {
  findByInvoiceId(invoiceId: string): Promise<readonly PaymentObligation[]>;
  list(
    filter: ObligationFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly PaymentObligation[]>;
}

/** Escritura de obligaciones creadas en la misma UoW de la emision. */
export interface ObligationWriter {
  insertAll(obligations: readonly PaymentObligation[]): Promise<void>;
}
