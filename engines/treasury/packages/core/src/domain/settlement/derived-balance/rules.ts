import type { Money } from "@pazos-dev/money";
import { MoneyRules, TextRules } from "../../shared/index.js";
import type { Allocation } from "../allocation/index.js";
import { CancellationRules } from "../cancellation/index.js";
import type { Cancellation } from "../cancellation/index.js";
import { DerivedBalanceError } from "./errors.js";

export interface DerivedBalanceInput {
  readonly obligationId: string;
  readonly obligationAmount: Money;
  readonly noteAmounts?: readonly Money[] | undefined;
  readonly allocations?: readonly Allocation[] | undefined;
  readonly cancellations?: readonly Cancellation[] | undefined;
}

/**
 * Saldo derivado de una obligacion: monto de la obligacion menos notas y pagos imputados.
 *
 * No lee ni escribe un saldo guardado en Treasury; la misma regla se expone en la consulta del
 * core y en la vista SQL del host (DT5), descontando solo imputaciones no anuladas.
 */
export class DerivedBalance {
  private constructor() {}

  static compute(input: DerivedBalanceInput): Money {
    if (!TextRules.isNonEmptyText(input.obligationId)) {
      throw DerivedBalanceError.invalidObligationId();
    }
    if (!MoneyRules.isNonNegativeMoney(input.obligationAmount)) {
      throw DerivedBalanceError.invalidObligationAmount();
    }
    const currency = input.obligationAmount.currency;

    let notes = MoneyRules.zero(currency);
    for (const note of input.noteAmounts ?? []) {
      if (!MoneyRules.isNonNegativeMoney(note)) {
        throw DerivedBalanceError.invalidNoteAmount();
      }
      if (!note.currency.equals(currency)) {
        throw DerivedBalanceError.currencyMismatch();
      }
      notes = notes.add(note);
    }

    const cancellations = input.cancellations ?? [];
    let allocated = MoneyRules.zero(currency);
    for (const allocation of input.allocations ?? []) {
      if (allocation.obligation.id !== input.obligationId) {
        continue;
      }
      if (CancellationRules.isCancelled(cancellations, "allocation", allocation.id.value)) {
        continue;
      }
      if (!allocation.appliedAmount.currency.equals(currency)) {
        throw DerivedBalanceError.currencyMismatch();
      }
      allocated = allocated.add(allocation.appliedAmount);
    }

    const balance = input.obligationAmount.subtract(notes).subtract(allocated);
    if (balance.minorUnits < 0n) {
      throw DerivedBalanceError.negativeBalance(input.obligationId, balance.toDecimal());
    }
    return balance;
  }
}
