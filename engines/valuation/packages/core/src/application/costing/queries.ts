import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";
import {
  ArticleId,
  CompanyScope,
  InstantRules,
  WarehouseId,
  WeightedAverageState,
} from "../../domain/index.js";
import type { CostAdjustment, CostOutflowPurpose } from "../../domain/index.js";
import { summarizeState } from "./cost-state.js";
import type { CostStateSummary } from "./cost-state.js";
import type {
  CostAdjustmentDto,
  CostAdjustmentQueryDto,
  CostLayerDto,
  CostOfSalesDto,
  CostOfSalesQueryDto,
  CostOutflowQueryDto,
  CostOutflowQueryResultDto,
  CostStateQueryDto,
  CostTransferQueryDto,
  CostTransferQueryResultDto,
  InventoryValueDto,
  InventoryValueQueryDto,
  UnitCostDto,
} from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import {
  costAdjustmentToDto,
  costLayerToDto,
  costOfSaleRecordToDto,
  costOutflowRecordToDto,
  costTransferRecordToDto,
  freezeMoneyDto,
} from "./mappers.js";
import type {
  CostingUnitOfWork,
  CostOutflowFilter,
  CostState,
  CostStateFilter,
  CostTransferFilter,
} from "./ports.js";
import { runWithReadSnapshot } from "./read-snapshot.js";

/** Consultas de solo lectura sobre el costo vigente, existencias, ventas y ajustes. */
export class CostingQueries {
  private constructor() {}

  static async unitCost(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    query: CostStateQueryDto,
  ): Promise<UnitCostDto | null> {
    const authorized = CompanyScope.from(scope);
    requireQueryObject(query);
    const articleId = ArticleId.from(query.articleId);
    const warehouseId = WarehouseId.from(query.warehouseId);
    return runWithReadSnapshot(unitOfWork, authorized, async (tx) => {
      const state = await tx.costStates.find(articleId, warehouseId);
      if (state === null) return null;
      let fallbackCurrency: Currency | undefined;
      if (!(state instanceof WeightedAverageState) && state.layers.length === 0) {
        const currency = await tx.settings.findFunctionalCurrency();
        if (currency === null) {
          throw CostingApplicationError.missingFunctionalCurrency();
        }
        fallbackCurrency = currency;
      }
      return unitCostDtoFromSummary(state, summarizeState(state, fallbackCurrency));
    });
  }

  static async inventoryValue(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    query: InventoryValueQueryDto = {},
  ): Promise<InventoryValueDto> {
    const authorized = CompanyScope.from(scope);
    const filter = parseStateFilter(query);
    return runWithReadSnapshot(unitOfWork, authorized, async (tx) => {
      const states = await tx.costStates.list(filter);
      const currency = await tx.settings.findFunctionalCurrency();
      const rows = states
        .map((state) => ({
          state,
          summary: summarizeState(state, currency ?? undefined),
        }))
        .toSorted(
          (left, right) =>
            compareText(left.state.articleId.value, right.state.articleId.value) ||
            compareText(left.state.warehouseId.value, right.state.warehouseId.value),
        );
      const items = Object.freeze(
        rows.map((row) => unitCostDtoFromSummary(row.state, row.summary)),
      );
      const first = rows[0];
      let totalValue: Money;
      if (first === undefined) {
        if (currency === null) {
          throw CostingApplicationError.missingFunctionalCurrency();
        }
        totalValue = Money.fromMinorUnits(0n, currency);
      } else {
        totalValue = rows
          .slice(1)
          .reduce((total, row) => total.add(row.summary.value), first.summary.value);
      }
      return Object.freeze({
        items,
        totalValue: freezeMoneyDto(totalValue.toJSON()),
      });
    });
  }

  static async costOfSales(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    query: CostOfSalesQueryDto,
  ): Promise<CostOfSalesDto> {
    const authorized = CompanyScope.from(scope);
    requireQueryObject(query);
    const from = InstantRules.parseInstant(query.from, () =>
      CostingApplicationError.invalidQuery("from must be a valid UTC instant"),
    );
    const to = InstantRules.parseInstant(query.to, () =>
      CostingApplicationError.invalidQuery("to must be a valid UTC instant"),
    );
    if (from.getTime() >= to.getTime()) {
      throw CostingApplicationError.invalidQuery("from must be earlier than to");
    }
    return runWithReadSnapshot(unitOfWork, authorized, async (tx) => {
      const fetched = [...(await tx.ledger.costOfSales.listByPeriod(from, to))].toSorted(
        (left, right) =>
          left.occurredAt.getTime() - right.occurredAt.getTime() ||
          compareText(left.id.value, right.id.value),
      );
      const first = fetched[0];
      let total: Money;
      if (first === undefined) {
        const currency = await tx.settings.findFunctionalCurrency();
        if (currency === null) {
          throw CostingApplicationError.missingFunctionalCurrency();
        }
        total = Money.fromMinorUnits(0n, currency);
      } else {
        total = fetched.slice(1).reduce((sum, record) => sum.add(record.cost), first.cost);
      }
      return Object.freeze({
        from: from.toISOString(),
        to: to.toISOString(),
        records: Object.freeze(fetched.map(costOfSaleRecordToDto)),
        total: freezeMoneyDto(total.toJSON()),
      });
    });
  }

  static async costLayers(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    query: CostStateQueryDto,
  ): Promise<readonly CostLayerDto[]> {
    const authorized = CompanyScope.from(scope);
    requireQueryObject(query);
    const articleId = ArticleId.from(query.articleId);
    const warehouseId = WarehouseId.from(query.warehouseId);
    return runWithReadSnapshot(unitOfWork, authorized, async (tx) => {
      const state = await tx.costStates.find(articleId, warehouseId);
      if (state === null || state instanceof WeightedAverageState) {
        return Object.freeze([]);
      }
      const layers = [...state.layers].toSorted((left, right) => left.sequence - right.sequence);
      return Object.freeze(layers.map(costLayerToDto));
    });
  }

  static async costAdjustments(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    query: CostAdjustmentQueryDto = {},
  ): Promise<readonly CostAdjustmentDto[]> {
    const authorized = CompanyScope.from(scope);
    const filter = parseStateFilter(query);
    return runWithReadSnapshot(unitOfWork, authorized, async (tx) => {
      const adjustments = [...(await tx.ledger.adjustments.list(filter))].toSorted((left, right) =>
        compareAdjustments(left, right),
      );
      return Object.freeze(adjustments.map(costAdjustmentToDto));
    });
  }

  static async costOutflows(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    query: CostOutflowQueryDto = {},
  ): Promise<CostOutflowQueryResultDto> {
    const authorized = CompanyScope.from(scope);
    const filter = parseOutflowFilter(query);
    return runWithReadSnapshot(unitOfWork, authorized, async (tx) => {
      const fetched = [...(await tx.ledger.outflows.list(filter))].toSorted(
        (left, right) =>
          left.occurredAt.getTime() - right.occurredAt.getTime() ||
          compareText(left.id.value, right.id.value),
      );
      const first = fetched[0];
      let total: Money;
      if (first === undefined) {
        const currency = await tx.settings.findFunctionalCurrency();
        if (currency === null) {
          throw CostingApplicationError.missingFunctionalCurrency();
        }
        total = Money.fromMinorUnits(0n, currency);
      } else {
        total = fetched.slice(1).reduce((sum, record) => sum.add(record.cost), first.cost);
      }
      return Object.freeze({
        records: Object.freeze(fetched.map(costOutflowRecordToDto)),
        total: freezeMoneyDto(total.toJSON()),
      });
    });
  }

  static async costTransfers(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    query: CostTransferQueryDto = {},
  ): Promise<CostTransferQueryResultDto> {
    const authorized = CompanyScope.from(scope);
    const filter = parseTransferFilter(query);
    return runWithReadSnapshot(unitOfWork, authorized, async (tx) => {
      const fetched = [...(await tx.ledger.transfers.list(filter))].toSorted(
        (left, right) =>
          left.occurredAt.getTime() - right.occurredAt.getTime() ||
          compareText(left.id.value, right.id.value),
      );
      return Object.freeze({
        records: Object.freeze(fetched.map(costTransferRecordToDto)),
      });
    });
  }
}

function unitCostDtoFromSummary(state: CostState, summary: CostStateSummary): UnitCostDto {
  return Object.freeze({
    articleId: state.articleId.value,
    warehouseId: state.warehouseId.value,
    method: summary.method,
    quantity: summary.quantity.toDecimal(),
    value: freezeMoneyDto(summary.value.toJSON()),
    unitCost: summary.unitCost === undefined ? null : summary.unitCost.toDecimal(),
  });
}

function requireQueryObject(value: unknown): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw CostingApplicationError.invalidQuery("query input must be an object");
  }
}

function parseStateFilter(query: InventoryValueQueryDto | CostAdjustmentQueryDto): CostStateFilter {
  requireQueryObject(query);
  return {
    ...(query.articleId === undefined ? {} : { articleId: ArticleId.from(query.articleId) }),
    ...(query.warehouseId === undefined
      ? {}
      : { warehouseId: WarehouseId.from(query.warehouseId) }),
  };
}

function parseOutflowFilter(query: CostOutflowQueryDto): CostOutflowFilter {
  requireQueryObject(query);
  const from = parseQueryInstant(query.from, "from");
  const to = parseQueryInstant(query.to, "to");
  requireQueryPeriod(from, to);
  return {
    ...(query.articleId === undefined ? {} : { articleId: ArticleId.from(query.articleId) }),
    ...(query.warehouseId === undefined
      ? {}
      : { warehouseId: WarehouseId.from(query.warehouseId) }),
    ...(query.purpose === undefined ? {} : { purpose: parseQueryPurpose(query.purpose) }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

function parseTransferFilter(query: CostTransferQueryDto): CostTransferFilter {
  requireQueryObject(query);
  const from = parseQueryInstant(query.from, "from");
  const to = parseQueryInstant(query.to, "to");
  requireQueryPeriod(from, to);
  return {
    ...(query.articleId === undefined ? {} : { articleId: ArticleId.from(query.articleId) }),
    ...(query.warehouseId === undefined
      ? {}
      : { warehouseId: WarehouseId.from(query.warehouseId) }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

function parseQueryInstant(value: unknown, field: string): Date | undefined {
  if (value === undefined) return undefined;
  return InstantRules.parseInstant(value, () =>
    CostingApplicationError.invalidQuery(`${field} must be a valid UTC instant`),
  );
}

function requireQueryPeriod(from: Date | undefined, to: Date | undefined): void {
  if (from !== undefined && to !== undefined && from.getTime() >= to.getTime()) {
    throw CostingApplicationError.invalidQuery("from must be earlier than to");
  }
}

function parseQueryPurpose(value: unknown): CostOutflowPurpose {
  if (value === "loss" || value === "service-consumption" || value === "purchase-return") {
    return value;
  }
  throw CostingApplicationError.invalidQuery(
    "purpose must be loss, service-consumption or purchase-return",
  );
}

function compareAdjustments(left: CostAdjustment, right: CostAdjustment): number {
  return (
    left.occurredAt.getTime() - right.occurredAt.getTime() ||
    compareText(left.id.value, right.id.value)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
