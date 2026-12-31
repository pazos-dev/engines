import type { CompanyScope } from "../../domain/index.js";
import { closeAccountOperation, registerAccountOperation } from "./account-operations.js";
import { recordAllocationOperation } from "./allocation-operations.js";
import { cancelMovementOperation } from "./cancellation-operations.js";
import { registerPaymentOperation, registerReceiptOperation } from "./movement-operations.js";
import { reconcileMovementOperation } from "./reconciliation-operations.js";
import type {
  CancelMovementDto,
  CancelMovementResult,
  CloseAccountDto,
  CloseAccountResult,
  ReconcileMovementDto,
  ReconcileMovementResult,
  RecordAllocationDto,
  RecordAllocationResult,
  RegisterAccountDto,
  RegisterAccountResult,
  RegisterPaymentDto,
  RegisterPaymentResult,
  RegisterReceiptDto,
  RegisterReceiptResult,
} from "./dto.js";
import type { SettlementUnitOfWork } from "./ports.js";

/** Comandos de cuentas, movimientos, imputaciones, anulaciones y conciliacion (DT1-DT6). */
export class SettlementCommands {
  private constructor() {}

  static async registerAccount(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    dto: RegisterAccountDto,
  ): Promise<RegisterAccountResult> {
    return registerAccountOperation(unitOfWork, scope, dto);
  }

  static async closeAccount(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    dto: CloseAccountDto,
  ): Promise<CloseAccountResult> {
    return closeAccountOperation(unitOfWork, scope, dto);
  }

  static async registerPayment(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    dto: RegisterPaymentDto,
  ): Promise<RegisterPaymentResult> {
    return registerPaymentOperation(unitOfWork, scope, dto);
  }

  static async registerReceipt(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    dto: RegisterReceiptDto,
  ): Promise<RegisterReceiptResult> {
    return registerReceiptOperation(unitOfWork, scope, dto);
  }

  static async recordAllocation(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    dto: RecordAllocationDto,
  ): Promise<RecordAllocationResult> {
    return recordAllocationOperation(unitOfWork, scope, dto);
  }

  static async cancelMovement(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    dto: CancelMovementDto,
  ): Promise<CancelMovementResult> {
    return cancelMovementOperation(unitOfWork, scope, dto);
  }

  static async reconcileMovement(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    dto: ReconcileMovementDto,
  ): Promise<ReconcileMovementResult> {
    return reconcileMovementOperation(unitOfWork, scope, dto);
  }
}
