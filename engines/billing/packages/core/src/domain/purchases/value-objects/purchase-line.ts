import type { Decimal, Money } from "@pazos-dev/money";

import type {
  CommercialLineKind,
  DiscountInput,
  PriceConversionInput,
  StockEffectInput,
  TaxApplicationInput,
} from "../../calculation/index.js";
import type { ValidityWindow, WarrantyPolicySnapshot } from "../../shared/index.js";
import { lineToInput, normalizeLine } from "../../sales/line.js";
import type { LineInput, NormalizedUnitPrice, PriceOverrideInput } from "../../sales/line.js";
import { PurchaseError } from "../errors.js";
import type { PurchaseCostComponentKind } from "./cost-component.js";

export interface PurchaseLineInput extends LineInput {
  readonly chargeKind?: PurchaseCostComponentKind | null | undefined;
}

const CHARGE_KINDS: readonly PurchaseCostComponentKind[] = [
  "freight",
  "insurance",
  "perception",
  "other",
];

/** Linea inmutable de una compra; conserva precio negociado, override y si un cargo ya es linea. */
export class PurchaseLine {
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
  readonly chargeKind: PurchaseCostComponentKind | null;

  constructor(input: PurchaseLineInput) {
    const line = normalizeLine(input, PurchaseError);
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
    this.chargeKind = parseChargeKind(input.chargeKind, line.kind);
    Object.freeze(this);
  }

  toInput(): PurchaseLineInput {
    const base = lineToInput(this);
    return this.chargeKind === null ? base : { ...base, chargeKind: this.chargeKind };
  }
}

function parseChargeKind(
  value: unknown,
  kind: CommercialLineKind,
): PurchaseCostComponentKind | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (kind !== "charge") {
    throw PurchaseError.invalidLine("chargeKind is only valid for charge lines");
  }
  if (typeof value !== "string" || !CHARGE_KINDS.includes(value as PurchaseCostComponentKind)) {
    throw PurchaseError.invalidLine(`unsupported chargeKind ${String(value)}`);
  }
  return value as PurchaseCostComponentKind;
}
