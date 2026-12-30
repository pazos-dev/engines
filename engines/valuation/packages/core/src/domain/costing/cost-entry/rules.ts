import { Currency, ExchangeRate, Money } from "@pazos-dev/money";
import {
  ArticleId,
  CostEntryId,
  InstantRules,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { CostEntryError } from "./errors.js";

export interface ResolvedCostConversion {
  readonly functionalMoney: Money;
  readonly exchangeRate: ExchangeRate | undefined;
}

/** Reglas de validacion y conversion de una entrada de costo. */
export class CostEntryRules {
  private constructor() {}

  static requireId(value: unknown): CostEntryId {
    if (!(value instanceof CostEntryId)) {
      throw CostEntryError.invalidEntry("cost entry id must be a CostEntryId");
    }
    return value;
  }

  static requireArticleId(value: unknown): ArticleId {
    if (!(value instanceof ArticleId)) {
      throw CostEntryError.invalidEntry("cost entry articleId must be an ArticleId");
    }
    return value;
  }

  static requireWarehouseId(value: unknown): WarehouseId {
    if (!(value instanceof WarehouseId)) {
      throw CostEntryError.invalidEntry("cost entry warehouseId must be a WarehouseId");
    }
    return value;
  }

  static requireSource(value: unknown): SourceReference {
    if (!(value instanceof SourceReference)) {
      throw CostEntryError.invalidEntry("cost entry source must be a SourceReference");
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (!(value instanceof Quantity)) {
      throw CostEntryError.invalidQuantity();
    }
    return value;
  }

  static requireDocumentMoney(value: unknown): Money {
    if (!(value instanceof Money)) {
      throw CostEntryError.invalidMoney();
    }
    if (value.minorUnits < 0n) {
      throw CostEntryError.negativeMoney();
    }
    return value;
  }

  static requireFunctionalCurrency(value: unknown): Currency {
    if (!(value instanceof Currency)) {
      throw CostEntryError.invalidCurrency();
    }
    return value;
  }

  static optionalExchangeRate(value: unknown): ExchangeRate | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!(value instanceof ExchangeRate)) {
      throw CostEntryError.invalidExchangeRate();
    }
    return value;
  }

  static parseOccurredAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostEntryError.invalidOccurredAt());
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostEntryError.invalidRecordedAt());
  }

  /** DV3: misma moneda no requiere tasa; moneda distinta exige tasa explicita y congela el snapshot. */
  static resolveConversion(
    documentMoney: Money,
    functionalCurrency: Currency,
    exchangeRate: ExchangeRate | undefined,
  ): ResolvedCostConversion {
    if (documentMoney.currency.equals(functionalCurrency)) {
      if (exchangeRate !== undefined) {
        throw CostEntryError.invalidExchangeRate(
          "a cost entry in the functional currency does not take an ExchangeRate",
        );
      }
      return { functionalMoney: documentMoney, exchangeRate: undefined };
    }
    if (exchangeRate === undefined) {
      throw CostEntryError.missingExchangeRate();
    }
    if (
      !exchangeRate.from.equals(documentMoney.currency) ||
      !exchangeRate.to.equals(functionalCurrency)
    ) {
      throw CostEntryError.invalidExchangeRate();
    }
    return {
      functionalMoney: exchangeRate.convert(documentMoney, "HALF_UP"),
      exchangeRate,
    };
  }
}
