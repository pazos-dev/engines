import type { Money } from "@pazos-dev/money";

/** Datos crudos de un movimiento inverso que anula un pago, cobro o imputacion. */
export interface CreateCancellationDto {
  readonly id: string;
  readonly targetKind: string;
  readonly targetId: string;
  readonly reason: string;
  readonly date: string;
  readonly amount: Money;
}
