import { Decimal, Money } from "@pazos-dev/money";

import { PriceSnapshot } from "../calculation/index.js";
import type {
  CommercialLineKind,
  DiscountInput,
  StockEffectInput,
  TaxApplicationInput,
  TaxApplicationStatus,
  PurchaseTaxTreatment,
} from "../calculation/index.js";
import { InvoiceError } from "./invoice-errors.js";

const LINE_KINDS: readonly CommercialLineKind[] = [
  "product",
  "service",
  "manual-service",
  "charge",
];
const TAX_STATUSES: readonly TaxApplicationStatus[] = ["taxed", "exempt", "notSubject"];

export interface InvoiceLineSnapshotProps {
  readonly kind: CommercialLineKind;
  readonly sellableId?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly price: PriceSnapshot;
  readonly lineDiscount?: DiscountInput | null | undefined;
  readonly taxes?: readonly TaxApplicationInput[] | undefined;
  readonly stockEffect?: StockEffectInput | null | undefined;
}

/** Snapshot fiscal y de precio heredado de la linea de origen confirmada. */
export class InvoiceLineSnapshot {
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly price: PriceSnapshot;
  readonly lineDiscount: DiscountInput | null;
  readonly taxes: readonly TaxApplicationInput[];
  readonly stockEffect: StockEffectInput | null;

  constructor(props: InvoiceLineSnapshotProps) {
    if (typeof props !== "object" || props === null) {
      throw InvoiceError.invalidLine("line snapshot must be an object");
    }
    if (!LINE_KINDS.includes(props.kind)) {
      throw InvoiceError.invalidLine(`unsupported kind ${String(props.kind)}`);
    }
    this.kind = props.kind;
    this.sellableId = optionalText(props.sellableId, "sellableId");
    this.description = optionalText(props.description, "description");
    if (this.sellableId === null && (this.kind === "product" || this.kind === "service")) {
      throw InvoiceError.invalidLine(`${this.kind} line requires a sellableId`);
    }
    if (this.description === null && (this.kind === "manual-service" || this.kind === "charge")) {
      throw InvoiceError.invalidLine(`${this.kind} line requires a description`);
    }
    if (!(props.price instanceof PriceSnapshot)) {
      throw InvoiceError.invalidLine("price must be a PriceSnapshot");
    }
    this.price = props.price;
    this.lineDiscount = normalizeDiscountInput(props.lineDiscount);
    this.taxes = normalizeTaxInputs(props.taxes ?? []);
    this.stockEffect = normalizeStockEffect(props.stockEffect, this.kind);
    Object.freeze(this);
  }

  equals(other: InvoiceLineSnapshot): boolean {
    if (!(other instanceof InvoiceLineSnapshot)) return false;
    return (
      this.kind === other.kind &&
      this.sellableId === other.sellableId &&
      this.description === other.description &&
      samePrice(this.price, other.price) &&
      sameDiscount(this.lineDiscount, other.lineDiscount) &&
      sameTaxInputs(this.taxes, other.taxes) &&
      sameStock(this.stockEffect, other.stockEffect)
    );
  }
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidLine(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}

function normalizeDiscountInput(value: unknown): DiscountInput | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object") {
    throw InvoiceError.invalidLine("lineDiscount must be an object");
  }
  const candidate = value as {
    readonly kind?: unknown;
    readonly amount?: unknown;
    readonly rate?: unknown;
  };
  if (candidate.kind === "amount" && candidate.amount instanceof Money) {
    return Object.freeze({ kind: "amount", amount: candidate.amount });
  }
  if (candidate.kind === "rate" && candidate.rate instanceof Decimal) {
    return Object.freeze({ kind: "rate", rate: candidate.rate });
  }
  throw InvoiceError.invalidLine("lineDiscount must be an amount Money or rate Decimal");
}

function normalizeTaxInputs(value: unknown): readonly TaxApplicationInput[] {
  if (!Array.isArray(value)) {
    throw InvoiceError.invalidLine("taxes must be an array");
  }
  const seen = new Set<string>();
  const result = value.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      throw InvoiceError.invalidLine("each tax application must be an object");
    }
    const candidate = entry as {
      readonly status?: unknown;
      readonly definition?: {
        readonly taxDefinitionId?: unknown;
        readonly code?: unknown;
        readonly name?: unknown;
        readonly rate?: unknown;
        readonly purchaseTreatment?: unknown;
      };
    };
    if (
      typeof candidate.status !== "string" ||
      !TAX_STATUSES.includes(candidate.status as TaxApplicationStatus)
    ) {
      throw InvoiceError.invalidLine(`unsupported tax status ${String(candidate.status)}`);
    }
    const definition = candidate.definition;
    if (typeof definition !== "object" || definition === null) {
      throw InvoiceError.invalidLine("tax application needs a definition");
    }
    const id = requireText(definition.taxDefinitionId, "taxDefinitionId");
    if (seen.has(id)) {
      throw InvoiceError.invalidLine(`duplicate tax definition ${id}`);
    }
    seen.add(id);
    if (!(definition.rate instanceof Decimal)) {
      throw InvoiceError.invalidLine("tax rate must be a Decimal");
    }
    if (definition.purchaseTreatment !== "credit" && definition.purchaseTreatment !== "cost") {
      throw InvoiceError.invalidLine("tax purchaseTreatment must be credit or cost");
    }
    const purchaseTreatment: PurchaseTaxTreatment = definition.purchaseTreatment;
    return Object.freeze({
      status: candidate.status as TaxApplicationStatus,
      definition: Object.freeze({
        taxDefinitionId: id,
        code: requireText(definition.code, "tax code"),
        name: requireText(definition.name, "tax name"),
        rate: definition.rate,
        purchaseTreatment,
      }),
    });
  });
  return Object.freeze(result);
}

function normalizeStockEffect(value: unknown, kind: CommercialLineKind): StockEffectInput | null {
  if (value === undefined || value === null) return null;
  if (kind !== "product") {
    throw InvoiceError.invalidLine("only product lines can affect stock");
  }
  if (typeof value !== "object") {
    throw InvoiceError.invalidLine("stockEffect must be an object");
  }
  const candidate = value as {
    readonly articleId?: unknown;
    readonly warehouseId?: unknown;
    readonly lotIds?: unknown;
  };
  let lotIds: readonly string[] | undefined;
  if (candidate.lotIds !== undefined) {
    if (!Array.isArray(candidate.lotIds)) {
      throw InvoiceError.invalidLine("lotIds must be an array");
    }
    lotIds = Object.freeze(candidate.lotIds.map((lotId) => requireText(lotId, "lotId")));
  }
  return Object.freeze({
    articleId: requireText(candidate.articleId, "articleId"),
    warehouseId: requireText(candidate.warehouseId, "warehouseId"),
    ...(lotIds === undefined ? {} : { lotIds }),
  });
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidLine(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function samePrice(left: PriceSnapshot, right: PriceSnapshot): boolean {
  if (
    !left.applied.equals(right.applied) ||
    !left.sourceAmount.equals(right.sourceAmount) ||
    left.kind !== right.kind
  ) {
    return false;
  }
  if ((left.reference === null) !== (right.reference === null)) return false;
  if (left.reference !== null && right.reference !== null) {
    if (
      left.reference.source !== right.reference.source ||
      left.reference.referenceId !== right.reference.referenceId ||
      !sameValidity(left.reference.validity, right.reference.validity)
    ) {
      return false;
    }
  }
  if ((left.override === null) !== (right.override === null)) return false;
  if (left.override !== null && right.override !== null) {
    if (
      left.override.source !== right.override.source ||
      left.override.actorId !== right.override.actorId ||
      left.override.reason !== right.override.reason ||
      !sameOptionalMoney(left.override.referencePrice, right.override.referencePrice)
    ) {
      return false;
    }
  }
  if ((left.conversion === null) !== (right.conversion === null)) return false;
  if (left.conversion !== null && right.conversion !== null) {
    if (
      !left.conversion.exchangeRate.equals(right.conversion.exchangeRate) ||
      left.conversion.source !== right.conversion.source ||
      !left.conversion.validity.equals(right.conversion.validity)
    ) {
      return false;
    }
  }
  return true;
}

function sameOptionalMoney(left: Money | null, right: Money | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function sameValidity(
  left: {
    readonly validFrom: Date;
    readonly validUntil: Date | null;
    equals(other: unknown): boolean;
  } | null,
  right: {
    readonly validFrom: Date;
    readonly validUntil: Date | null;
    equals(other: unknown): boolean;
  } | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function sameDiscount(left: DiscountInput | null, right: DiscountInput | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.kind !== right.kind) return false;
  if (left.kind === "amount" && right.kind === "amount") {
    return left.amount.equals(right.amount);
  }
  if (left.kind === "rate" && right.kind === "rate") {
    return left.rate.equals(right.rate);
  }
  return false;
}

function sameTaxInputs(
  left: readonly TaxApplicationInput[],
  right: readonly TaxApplicationInput[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined || b === undefined) return false;
    if (
      a.status !== b.status ||
      a.definition.taxDefinitionId !== b.definition.taxDefinitionId ||
      a.definition.code !== b.definition.code ||
      a.definition.name !== b.definition.name ||
      !a.definition.rate.equals(b.definition.rate) ||
      a.definition.purchaseTreatment !== b.definition.purchaseTreatment
    ) {
      return false;
    }
  }
  return true;
}

function sameStock(left: StockEffectInput | null, right: StockEffectInput | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.articleId !== right.articleId || left.warehouseId !== right.warehouseId) {
    return false;
  }
  const leftLots = left.lotIds ?? [];
  const rightLots = right.lotIds ?? [];
  if (leftLots.length !== rightLots.length) return false;
  return leftLots.every((lotId, index) => lotId === rightLots[index]);
}
