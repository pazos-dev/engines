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
    this.#recordedAt = InstantRules.requireInstant(dto.recordedAt, invalid);
    Object.freeze(this);
  }

  static create(dto: CreateMaterialFactDto): MaterialFact {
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

  /** Mismos datos de negocio: autor y hora de registro no cuentan. */
  sameFact(other: MaterialFact): boolean {
    return (
      this.orderId.equals(other.orderId) &&
      this.lineId.equals(other.lineId) &&
      this.kind === other.kind &&
      this.materialRef === other.materialRef &&
      this.unit === other.unit &&
      this.quantity.equals(other.quantity) &&
      this.origin?.orderId === other.origin?.orderId &&
      this.origin?.outputId === other.origin?.outputId
    );
  }
}
