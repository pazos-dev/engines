import { Decimal } from "@pazos-dev/money";
import { LineId } from "../lines/value-objects/line-id.js";
import type { OutputRef } from "../outputs/dto.js";
import { requireOutputRef } from "../outputs/rules.js";
import { OrderId } from "../orders/value-objects/order-id.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { CreateMaterialFactDto } from "./dto.js";
import { MaterialError } from "./errors.js";
import { MATERIAL_FACT_KINDS, MaterialRules } from "./rules.js";
import type { MaterialFactKind } from "./rules.js";
import { MaterialFactId } from "./value-objects/material-fact-id.js";

/** Hecho material inmutable; una correccion es otro hecho que lo compensa (R5). */
export class MaterialFact {
  readonly id: MaterialFactId;
  readonly orderId: OrderId;
  readonly lineId: LineId;
  readonly kind: MaterialFactKind;
  readonly materialRef: string;
  readonly quantity: Decimal;
  readonly unit: string;
  readonly actorId: string;
  readonly origin: OutputRef | undefined;
  /** Falta solo en consumos y en devoluciones guardadas antes de que se exigiera (S36). */
  readonly reversesFactId: string | undefined;
  readonly #recordedAt: Date;

  private constructor(dto: CreateMaterialFactDto) {
    const invalid = () => MaterialError.invalidFact();
    if (!MATERIAL_FACT_KINDS.includes(dto.kind)) throw invalid();
    this.id = new MaterialFactId(dto.id);
    this.orderId = new OrderId(dto.orderId);
    this.lineId = new LineId(dto.lineId);
    this.kind = dto.kind;
    this.materialRef = TextRules.requireText(dto.materialRef, invalid);
    this.quantity = MaterialRules.requireQuantity(dto.quantity, invalid);
    this.unit = TextRules.requireText(dto.unit, invalid);
    this.actorId = TextRules.requireText(dto.actorId, invalid);
    this.origin = dto.origin === undefined ? undefined : requireOutputRef(dto.origin);
    this.reversesFactId =
      dto.reversesFactId === undefined
        ? undefined
        : TextRules.requireText(dto.reversesFactId, () => MaterialError.invalidReversal());
    if (this.reversesFactId !== undefined && !MaterialRules.isReversal(this.kind)) {
      throw MaterialError.invalidReversal();
    }
    this.#recordedAt = InstantRules.requireInstant(dto.recordedAt, invalid);
    Object.freeze(this);
  }

  static create(dto: CreateMaterialFactDto): MaterialFact {
    const fact = new MaterialFact(dto);
    if (MaterialRules.isReversal(fact.kind) && fact.reversesFactId === undefined) {
      throw MaterialError.invalidReversal();
    }
    return fact;
  }

  /**
   * Los datos con que se repite un hecho guardado sin referencia: se comparan sin exigirla, para que
   * su id permanente siga repitiendo el resultado. No sirve para registrar un hecho nuevo.
   */
  static repeat(dto: CreateMaterialFactDto): MaterialFact {
    return new MaterialFact(dto);
  }

  /** Reconstruccion desde la cantidad guardada como texto exacto; solo la usan los adaptadores. */
  static rehydrate(
    stored: Omit<CreateMaterialFactDto, "quantity"> & { readonly quantity: string },
  ): MaterialFact {
    return new MaterialFact({ ...stored, quantity: Decimal.fromDecimal(stored.quantity) });
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  /**
   * Con los hechos ya guardados de la orden: el referido es un consumo de la misma linea, material y
   * unidad, y lo que se revierte de el nunca lo supera (S36).
   */
  requireReversible(orderFacts: readonly MaterialFact[]): void {
    if (this.reversesFactId === undefined) return;
    const target = orderFacts.find((fact) => fact.id.value === this.reversesFactId);
    if (
      target === undefined ||
      MaterialRules.isReversal(target.kind) ||
      !target.orderId.equals(this.orderId) ||
      !target.lineId.equals(this.lineId) ||
      target.materialRef !== this.materialRef ||
      target.unit !== this.unit
    ) {
      throw MaterialError.invalidReversal();
    }
    const reversed = orderFacts
      .filter((fact) => fact.reversesFactId === this.reversesFactId)
      .reduce((total, fact) => total.add(fact.quantity), this.quantity);
    if (reversed.compare(target.quantity) > 0) throw MaterialError.returnExceedsConsumption();
  }

  /** Mismos datos de negocio: autor y hora de registro no cuentan. */
  sameFact(other: MaterialFact): boolean {
    return (
      this.orderId.equals(other.orderId) &&
      this.lineId.equals(other.lineId) &&
      this.kind === other.kind &&
      this.materialRef === other.materialRef &&
      this.unit === other.unit &&
      this.quantity.equals(other.quantity) &&
      this.reversesFactId === other.reversesFactId &&
      this.origin?.orderId === other.origin?.orderId &&
      this.origin?.outputId === other.origin?.outputId
    );
  }
}
