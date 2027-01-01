import { Decimal } from "@pazos-dev/money";
import { LineId } from "../lines/value-objects/line-id.js";
import { OrderId } from "../orders/value-objects/order-id.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { CreateExecutionDto } from "./dto.js";
import { ExecutionError } from "./errors.js";
import { ExecutionId } from "./value-objects/execution-id.js";

/** Avance inmutable de una linea; nunca se corrige ni se borra (R4). */
export class Execution {
  readonly id: ExecutionId;
  readonly orderId: OrderId;
  readonly lineId: LineId;
  readonly quantity: Decimal;
  readonly actorId: string;
  readonly lineRevision: number;
  readonly authorizationId: string;
  readonly #effectiveAt: Date;
  readonly #recordedAt: Date;

  private constructor(dto: CreateExecutionDto) {
    const invalid = () => ExecutionError.invalid();
    if (!(dto.quantity instanceof Decimal) || dto.quantity.coefficient <= 0n) throw invalid();
    this.id = new ExecutionId(dto.id);
    this.orderId = new OrderId(dto.orderId);
    this.lineId = new LineId(dto.lineId);
    this.quantity = dto.quantity;
    this.actorId = TextRules.requireText(dto.actorId, invalid);
    if (!Number.isSafeInteger(dto.lineRevision) || dto.lineRevision < 1) throw invalid();
    this.lineRevision = dto.lineRevision;
    this.authorizationId = TextRules.requireText(dto.authorizationId, invalid);
    this.#effectiveAt = InstantRules.requireInstant(dto.effectiveAt, invalid);
    this.#recordedAt = InstantRules.requireInstant(dto.recordedAt, invalid);
    Object.freeze(this);
  }

  static create(dto: CreateExecutionDto): Execution {
    return new Execution(dto);
  }

  /** Reconstruccion desde la cantidad guardada como texto exacto; solo la usan los adaptadores. */
  static rehydrate(
    stored: Omit<CreateExecutionDto, "quantity"> & { readonly quantity: string },
  ): Execution {
    return new Execution({ ...stored, quantity: Decimal.fromDecimal(stored.quantity) });
  }

  get effectiveAt(): Date {
    return new Date(this.#effectiveAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  /** Mismos datos de negocio: autor, hora de registro y cobertura (que se deriva) no cuentan. */
  sameFact(other: Execution): boolean {
    return (
      this.orderId.equals(other.orderId) &&
      this.lineId.equals(other.lineId) &&
      this.quantity.equals(other.quantity) &&
      this.#effectiveAt.getTime() === other.#effectiveAt.getTime()
    );
  }
}
