import type { Currency, Money } from "@pazos-dev/money";

/** Datos crudos para registrar un cobro con contraparte, medio, fecha y clave idempotente. */
export interface CreateReceiptDto {
  readonly id: string;
  readonly partyId: string;
  readonly accountId?: string | null | undefined;
  readonly method: string;
  readonly date: string;
  readonly amount: Money;
  readonly currency?: Currency | undefined;
  readonly externalReference?: string | null | undefined;
  readonly state?: string | undefined;
  readonly idempotencyKey: string;
}
