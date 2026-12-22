import { Decimal, ExchangeRate, Money } from "@pazos-dev/money";

import type {
  DiscountInput,
  PriceConversionInput,
  StockEffectInput,
  TaxApplicationInput,
  TaxApplicationStatus,
  CommercialLineKind,
  PurchaseTaxTreatment,
} from "../calculation/index.js";
import { normalizeWarrantyPolicy, ValidityWindow } from "../shared/index.js";
import type { DomainError, WarrantyPolicySnapshot } from "../shared/index.js";
import type {
  LineErrorFactory,
  NormalizedUnitPrice,
  PriceOverrideInput,
  UnitPriceInput,
} from "./line.js";

const TAX_STATUSES: readonly TaxApplicationStatus[] = ["taxed", "exempt", "notSubject"];

export function normalizeUnitPrice(
  value: unknown,
  lineId: string,
  create: LineErrorFactory,
): NormalizedUnitPrice {
  if (typeof value !== "object" || value === null) {
    throw create.invalidLine("unitPrice must be an object");
  }
  const candidate = value as Partial<UnitPriceInput> & { readonly kind?: unknown };
  if (candidate.kind === "reference") {
    const source = candidate.source;
    if (source !== "list" && source !== "offer") {
      throw create.invalidLine("reference price source must be list or offer");
    }
    const referencePrice = candidate.referencePrice;
    if (!(referencePrice instanceof Money)) {
      throw create.invalidLine("referencePrice must be a Money");
    }
    const applied = candidate.appliedPrice === undefined ? referencePrice : candidate.appliedPrice;
    if (!(applied instanceof Money)) {
      throw create.invalidLine("appliedPrice must be a Money");
    }
    const priceOverride = parseOverride(candidate.priceOverride, create);
    if (!sameMoney(applied, referencePrice) && priceOverride === null) {
      throw create.priceOverrideRequired(lineId);
    }
    return Object.freeze({
      kind: "reference",
      source,
      referenceId: optionalText(candidate.referenceId, "referenceId", create),
      validity: parseValidity(candidate.validity, create),
      referencePrice,
      appliedPrice: applied,
      priceOverride,
      conversion: parseConversion(candidate.conversion, create),
    });
  }
  if (candidate.kind === "manual") {
    const applied = candidate.appliedPrice;
    if (!(applied instanceof Money)) {
      throw create.invalidLine("appliedPrice must be a Money");
    }
    const referencePrice = candidate.referencePrice;
    if (
      referencePrice !== undefined &&
      referencePrice !== null &&
      !(referencePrice instanceof Money)
    ) {
      throw create.invalidLine("referencePrice must be a Money or null");
    }
    if (candidate.priceOverride === undefined || candidate.priceOverride === null) {
      throw create.priceOverrideRequired(lineId);
    }
    const priceOverride = parseOverride(candidate.priceOverride, create);
    if (priceOverride === null) {
      throw create.priceOverrideRequired(lineId);
    }
    return Object.freeze({
      kind: "manual",
      source: null,
      referenceId: null,
      validity: null,
      referencePrice: referencePrice === undefined ? null : referencePrice,
      appliedPrice: applied,
      priceOverride,
      conversion: parseConversion(candidate.conversion, create),
    });
  }
  throw create.invalidLine("unitPrice kind must be reference or manual");
}

function parseOverride(value: unknown, create: LineErrorFactory): PriceOverrideInput | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object") {
    throw create.invalidPriceOverride("priceOverride must be an object");
  }
  const candidate = value as { readonly actorId?: unknown; readonly reason?: unknown };
  const actorId = requireOverrideText(candidate.actorId, "actorId", create);
  const reason = requireOverrideText(candidate.reason, "reason", create);
  return Object.freeze({ actorId, reason });
}

function requireOverrideText(value: unknown, field: string, create: LineErrorFactory): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create.invalidPriceOverride(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function parseValidity(value: unknown, create: LineErrorFactory): ValidityWindow | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!(value instanceof ValidityWindow)) {
    throw create.invalidLine("validity must be a ValidityWindow");
  }
  return value;
}

function parseConversion(value: unknown, create: LineErrorFactory): PriceConversionInput | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object") {
    throw create.invalidLine("conversion must be an object");
  }
  const candidate = value as {
    readonly exchangeRate?: unknown;
    readonly source?: unknown;
    readonly validity?: unknown;
  };
  if (!(candidate.exchangeRate instanceof ExchangeRate)) {
    throw create.invalidLine("conversion exchangeRate must be an ExchangeRate");
  }
  const source = requireText(candidate.source, "conversion source", create.invalidLine);
  if (!(candidate.validity instanceof ValidityWindow)) {
    throw create.invalidLine("conversion validity must be a ValidityWindow");
  }
  return Object.freeze({
    exchangeRate: candidate.exchangeRate,
    source,
    validity: candidate.validity,
  });
}

export function normalizeDiscount(value: unknown, create: LineErrorFactory): DiscountInput | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object") {
    throw create.invalidLine("lineDiscount must be an object");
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
  throw create.invalidLine("lineDiscount must be an amount Money or rate Decimal");
}

export function normalizeTaxes(
  value: unknown,
  create: LineErrorFactory,
): readonly TaxApplicationInput[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw create.invalidLine("taxes must be an array");
  }
  return Object.freeze(value.map((entry) => normalizeTax(entry, create)));
}

function normalizeTax(entry: unknown, create: LineErrorFactory): TaxApplicationInput {
  if (typeof entry !== "object" || entry === null) {
    throw create.invalidLine("each tax application must be an object");
  }
  const candidate = entry as { readonly status?: unknown; readonly definition?: unknown };
  if (
    typeof candidate.status !== "string" ||
    !TAX_STATUSES.includes(candidate.status as TaxApplicationStatus)
  ) {
    throw create.invalidLine(`unsupported tax status ${String(candidate.status)}`);
  }
  if (typeof candidate.definition !== "object" || candidate.definition === null) {
    throw create.invalidLine("tax application needs a definition");
  }
  const definition = candidate.definition as {
    readonly taxDefinitionId?: unknown;
    readonly code?: unknown;
    readonly name?: unknown;
    readonly rate?: unknown;
    readonly purchaseTreatment?: unknown;
  };
  if (!(definition.rate instanceof Decimal)) {
    throw create.invalidLine("tax definition rate must be a Decimal");
  }
  if (definition.purchaseTreatment !== "credit" && definition.purchaseTreatment !== "cost") {
    throw create.invalidLine("tax purchaseTreatment must be credit or cost");
  }
  const purchaseTreatment: PurchaseTaxTreatment = definition.purchaseTreatment;
  return Object.freeze({
    status: candidate.status as TaxApplicationStatus,
    definition: Object.freeze({
      taxDefinitionId: requireText(
        definition.taxDefinitionId,
        "taxDefinitionId",
        create.invalidLine,
      ),
      code: requireText(definition.code, "tax code", create.invalidLine),
      name: requireText(definition.name, "tax name", create.invalidLine),
      rate: definition.rate,
      purchaseTreatment,
    }),
  });
}

export function normalizeStockEffect(
  value: unknown,
  kind: CommercialLineKind,
  create: LineErrorFactory,
): StockEffectInput | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (kind !== "product") {
    throw create.invalidLine("only product lines can affect stock");
  }
  if (typeof value !== "object") {
    throw create.invalidLine("stockEffect must be an object");
  }
  const candidate = value as {
    readonly articleId?: unknown;
    readonly warehouseId?: unknown;
    readonly lotIds?: unknown;
  };
  const articleId = requireText(candidate.articleId, "articleId", create.invalidLine);
  const warehouseId = requireText(candidate.warehouseId, "warehouseId", create.invalidLine);
  let lotIds: readonly string[] | undefined;
  if (candidate.lotIds !== undefined) {
    if (!Array.isArray(candidate.lotIds)) {
      throw create.invalidLine("lotIds must be an array");
    }
    lotIds = Object.freeze(
      candidate.lotIds.map((lotId) => requireText(lotId, "lotId", create.invalidLine)),
    );
  }
  return Object.freeze({
    articleId,
    warehouseId,
    ...(lotIds === undefined ? {} : { lotIds }),
  });
}

export function requireText(
  value: unknown,
  field: string,
  create: (detail: string) => DomainError,
): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create(`${field} must be a non-empty string`);
  }
  return value.trim();
}

export function normalizeWarrantyPolicyLine(
  value: unknown,
  create: LineErrorFactory,
): WarrantyPolicySnapshot | null {
  return normalizeWarrantyPolicy(value, create.invalidWarrantyPolicy);
}

export function optionalText(
  value: unknown,
  field: string,
  create: LineErrorFactory,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw create.invalidLine(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}

function sameMoney(left: Money, right: Money): boolean {
  return left.currency.equals(right.currency) && left.minorUnits === right.minorUnits;
}
