import type { CurrencyJSON } from "@pazos-dev/money";
import type { CompanyScope } from "../../domain/index.js";
import { recordAdjustmentOperation } from "./adjustment-operations.js";
import {
  closePeriodOperation,
  setFunctionalCurrencyOperation,
  setMethodConfigOperation,
} from "./configuration-operations.js";
import type {
  ClosedPeriodDto,
  ClosePeriodDto,
  CostMethodConfigDto,
  RecordCostAdjustmentDto,
  RecordCostAdjustmentResult,
  RecordCostEntryDto,
  RecordCostEntryResult,
  RecordCostIssueDto,
  RecordCostIssueResult,
  SetFunctionalCurrencyDto,
  SetMethodConfigDto,
} from "./dto.js";
import { recordEntryOperation } from "./entry-operations.js";
import { recordIssueOperation } from "./issue-operations.js";
import type { CostingUnitOfWork } from "./ports.js";

/** Comandos de configuracion, entradas, salidas y ajustes de costo (DV1-DV5). */
export class CostingCommands {
  private constructor() {}

  static async setMethodConfig(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: SetMethodConfigDto,
  ): Promise<CostMethodConfigDto> {
    return setMethodConfigOperation(unitOfWork, scope, dto);
  }

  static async setFunctionalCurrency(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: SetFunctionalCurrencyDto,
  ): Promise<CurrencyJSON> {
    return setFunctionalCurrencyOperation(unitOfWork, scope, dto);
  }

  static async closePeriod(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: ClosePeriodDto,
  ): Promise<ClosedPeriodDto> {
    return closePeriodOperation(unitOfWork, scope, dto);
  }

  static async recordEntry(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostEntryDto,
  ): Promise<RecordCostEntryResult> {
    return recordEntryOperation(unitOfWork, scope, dto);
  }

  static async recordIssue(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostIssueDto,
  ): Promise<RecordCostIssueResult> {
    return recordIssueOperation(unitOfWork, scope, dto);
  }

  static async recordAdjustment(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostAdjustmentDto,
  ): Promise<RecordCostAdjustmentResult> {
    return recordAdjustmentOperation(unitOfWork, scope, dto);
  }
}
