import type { CurrencyJSON } from "@pazos-dev/money";
import type { CompanyScope } from "../../domain/index.js";
import { recordAdjustmentOperation } from "./adjustment-operations.js";
import {
  closePeriodOperation,
  setFunctionalCurrencyOperation,
  setMethodConfigOperation,
} from "./configuration-operations.js";
import { recordCustomerReturnOperation } from "./customer-return-operations.js";
import type {
  ClosedPeriodDto,
  ClosePeriodDto,
  CostMethodConfigDto,
  RecordCostAdjustmentDto,
  RecordCostAdjustmentResult,
  RecordCostCustomerReturnDto,
  RecordCostCustomerReturnResult,
  RecordCostEntryDto,
  RecordCostEntryResult,
  RecordCostIssueDto,
  RecordCostIssueResult,
  RecordCostLossDto,
  RecordCostLossResult,
  RecordCostPurchaseReturnDto,
  RecordCostPurchaseReturnResult,
  RecordCostServiceConsumptionDto,
  RecordCostServiceConsumptionResult,
  RecordCostTransferDto,
  RecordCostTransferResult,
  SetFunctionalCurrencyDto,
  SetMethodConfigDto,
} from "./dto.js";
import { recordEntryOperation } from "./entry-operations.js";
import { recordIssueOperation } from "./issue-operations.js";
import {
  recordLossOperation,
  recordPurchaseReturnOperation,
  recordServiceConsumptionOperation,
} from "./outflow-operations.js";
import type { CostingUnitOfWork } from "./ports.js";
import { recordTransferOperation } from "./transfer-operations.js";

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

  static async recordLoss(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostLossDto,
  ): Promise<RecordCostLossResult> {
    return recordLossOperation(unitOfWork, scope, dto);
  }

  static async recordServiceConsumption(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostServiceConsumptionDto,
  ): Promise<RecordCostServiceConsumptionResult> {
    return recordServiceConsumptionOperation(unitOfWork, scope, dto);
  }

  static async recordPurchaseReturn(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostPurchaseReturnDto,
  ): Promise<RecordCostPurchaseReturnResult> {
    return recordPurchaseReturnOperation(unitOfWork, scope, dto);
  }

  static async recordTransfer(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostTransferDto,
  ): Promise<RecordCostTransferResult> {
    return recordTransferOperation(unitOfWork, scope, dto);
  }

  static async recordCustomerReturn(
    unitOfWork: CostingUnitOfWork,
    scope: CompanyScope,
    dto: RecordCostCustomerReturnDto,
  ): Promise<RecordCostCustomerReturnResult> {
    return recordCustomerReturnOperation(unitOfWork, scope, dto);
  }
}
