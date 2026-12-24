import type { Decimal, Money } from "@pazos-dev/money";

import type {
  CommercialLineKind,
  DiscountInput,
  PriceConversionInput,
  StockEffectInput,
  TaxApplicationInput,
} from "../../calculation/index.js";
import type { ValidityWindow, WarrantyPolicySnapshot } from "../../shared/index.js";
import { SaleError } from "../errors.js";
import { lineToInput, normalizeLine } from "../line.js";
import type { LineInput, NormalizedUnitPrice, PriceOverrideInput } from "../line.js";

/** Linea inmutable de una venta; conserva precio, procedencia y override acordados. */
export class SaleLine {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly quantity: Decimal;
  readonly unitPrice: NormalizedUnitPrice;
  readonly referenceSource: "list" | "offer" | null;
  readonly referenceId: string | null;
  readonly referenceValidity: ValidityWindow | null;
  readonly referencePrice: Money | null;
  readonly appliedPrice: Money;
  readonly priceOverride: PriceOverrideInput | null;
  readonly conversion: PriceConversionInput | null;
  readonly lineDiscount: DiscountInput | null;
  readonly taxes: readonly TaxApplicationInput[];
  readonly stockEffect: StockEffectInput | null;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;

  constructor(input: LineInput) {
    const line = normalizeLine(input, SaleError);
    this.lineId = line.lineId;
    this.kind = line.kind;
    this.sellableId = line.sellableId;
    this.description = line.description;
    this.quantity = line.quantity;
    this.unitPrice = line.unitPrice;
    this.referenceSource = line.unitPrice.source;
    this.referenceId = line.unitPrice.referenceId;
    this.referenceValidity = line.unitPrice.validity;
    this.referencePrice = line.unitPrice.referencePrice;
    this.appliedPrice = line.unitPrice.appliedPrice;
    this.priceOverride = line.unitPrice.priceOverride;
    this.conversion = line.unitPrice.conversion;
    this.lineDiscount = line.lineDiscount;
    this.taxes = line.taxes;
    this.stockEffect = line.stockEffect;
    this.warrantyPolicy = line.warrantyPolicy;
    Object.freeze(this);
  }

  toInput(): LineInput {
    return lineToInput(this);
  }
}
