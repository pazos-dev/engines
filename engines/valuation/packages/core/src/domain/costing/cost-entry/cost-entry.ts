import { Decimal } from "@pazos-dev/money";
import type { ExchangeRate, Money } from "@pazos-dev/money";
import type {
  ArticleId,
  CostEntryId,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { UnitCost } from "../../shared/index.js";
import { CostEntryError } from "./errors.js";
import { CostEntryRules } from "./rules.js";

export interface CostEntryProps {
  readonly id: unknown;
  readonly articleId: unknown;
  readonly warehouseId: unknown;
  readonly source: unknown;
  readonly quantity: unknown;
  readonly documentMoney: unknown;
  readonly functionalCurrency: unknown;
  readonly exchangeRate?: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
}

/**
 * Entrada de costo inmutable de un articulo en un deposito. Conserva el importe original del
 * documento, la tasa congelada cuando convierte (DV3) y el total en moneda funcional.
 */
export class CostEntry {
  readonly id: CostEntryId;
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly documentMoney: Money;
  readonly exchangeRate?: ExchangeRate;
  readonly functionalMoney: Money;
  readonly unitCost: UnitCost;
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;

  private constructor(
    id: CostEntryId,
    articleId: ArticleId,
    warehouseId: WarehouseId,
    source: SourceReference,
    quantity: Quantity,
    documentMoney: Money,
    exchangeRate: ExchangeRate | undefined,
    functionalMoney: Money,
    occurredAt: Date,
    recordedAt: Date,
  ) {
    this.id = id;
    this.articleId = articleId;
    this.warehouseId = warehouseId;
    this.source = source;
    this.quantity = quantity;
    this.documentMoney = documentMoney;
    if (exchangeRate !== undefined) {
      this.exchangeRate = exchangeRate;
    }
    this.functionalMoney = functionalMoney;
    // Costo unitario con Decimal exacto y redondeo explicito a 12 decimales.
    this.unitCost = UnitCost.fromValue(
      Decimal.fromDecimal(functionalMoney.toDecimal()).divide(quantity.value, 12, "HALF_UP"),
    );
    this.#occurredAt = occurredAt;
    this.#recordedAt = recordedAt;
    Object.freeze(this);
  }

  static create(props: CostEntryProps): CostEntry {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw CostEntryError.invalidEntry();
    }
    const id = CostEntryRules.requireId(props.id);
    const articleId = CostEntryRules.requireArticleId(props.articleId);
    const warehouseId = CostEntryRules.requireWarehouseId(props.warehouseId);
    const source = CostEntryRules.requireSource(props.source);
    const quantity = CostEntryRules.requireQuantity(props.quantity);
    const documentMoney = CostEntryRules.requireDocumentMoney(props.documentMoney);
    const functionalCurrency = CostEntryRules.requireFunctionalCurrency(props.functionalCurrency);
    const exchangeRate = CostEntryRules.optionalExchangeRate(props.exchangeRate);
    const conversion = CostEntryRules.resolveConversion(
      documentMoney,
      functionalCurrency,
      exchangeRate,
    );
    const occurredAt = CostEntryRules.parseOccurredAt(props.occurredAt);
    const recordedAt = CostEntryRules.parseRecordedAt(props.recordedAt);
    return new CostEntry(
      id,
      articleId,
      warehouseId,
      source,
      quantity,
      documentMoney,
      conversion.exchangeRate,
      conversion.functionalMoney,
      occurredAt,
      recordedAt,
    );
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: CostEntry): boolean {
    return other instanceof CostEntry && this.id.equals(other.id);
  }
}
