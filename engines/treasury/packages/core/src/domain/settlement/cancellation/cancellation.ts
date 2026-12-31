import type { Money } from "@pazos-dev/money";
import type { CreateCancellationDto } from "./dto.js";
import { CancellationRules, type CancellationTargetKind } from "./rules.js";
import { CancellationId } from "./value-objects/cancellation-id.js";

/**
 * Movimiento inverso con motivo que anula un pago, cobro o imputacion.
 *
 * El original no se edita: la anulacion es un hecho nuevo que la consulta de disponibilidad y el
 * saldo derivado descuentan para devolver el importe a disponible.
 */
export class Cancellation {
  readonly id: CancellationId;
  readonly targetKind: CancellationTargetKind;
  readonly targetId: string;
  readonly reason: string;
  readonly date: string;
  readonly amount: Money;

  constructor(dto: CreateCancellationDto, existing: readonly Cancellation[] = []) {
    const targetKind = CancellationRules.targetKind(dto.targetKind);
    const targetId = CancellationRules.targetId(dto.targetId);
    CancellationRules.assertNotAlreadyCancelled(existing, targetKind, targetId);

    this.id = new CancellationId(dto.id);
    this.targetKind = targetKind;
    this.targetId = targetId;
    this.reason = CancellationRules.reason(dto.reason);
    this.date = CancellationRules.date(dto.date);
    this.amount = CancellationRules.amount(dto.amount);
    Object.freeze(this);
  }

  equals(other: Cancellation): boolean {
    return other instanceof Cancellation && this.id.equals(other.id);
  }
}
