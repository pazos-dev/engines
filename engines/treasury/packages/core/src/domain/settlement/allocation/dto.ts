import type { ExchangeRate, Money } from "@pazos-dev/money";
import type { Allocation } from "./allocation.js";
import type {
  ObligationSnapshot,
  ObligationSnapshotProps,
} from "./value-objects/obligation-snapshot.js";
import type { Cancellation } from "../cancellation/index.js";
import type { Payment } from "../payment/index.js";
import type { Receipt } from "../receipt/index.js";

/** Datos crudos de una imputacion desde un pago o cobro hacia una obligacion opaca. */
export interface CreateAllocationDto {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly paymentId?: string | undefined;
  readonly receiptId?: string | undefined;
  readonly date: string;
  readonly amount: Money;
  readonly obligation: ObligationSnapshot | ObligationSnapshotProps;
  readonly exchangeRate?: ExchangeRate | null | undefined;
}

/** Estado ya registrado que la imputacion necesita para verificar disponibilidad y anulaciones. */
export interface AllocationContext {
  readonly payment?: Payment | undefined;
  readonly receipt?: Receipt | undefined;
  readonly allocations?: readonly Allocation[] | undefined;
  readonly cancellations?: readonly Cancellation[] | undefined;
}
