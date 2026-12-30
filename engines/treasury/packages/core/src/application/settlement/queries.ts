import type { Money } from "@pazos-dev/money";
import {
  CompanyScope,
  DateRules,
  DerivedBalance,
  PaginationError,
  PaginationRules,
  ReconciliationRules,
  TextRules,
} from "../../domain/index.js";
import type {
  Allocation as AllocationRecord,
  Cancellation,
  Payment,
  Receipt,
} from "../../domain/index.js";
import type {
  DerivedBalanceDto,
  DerivedBalanceQueryDto,
  MovementAvailabilityDto,
  MovementAvailabilityQueryDto,
  MovementDto,
  MovementsPageDto,
  MovementsQueryDto,
  ReconciliationStatusDto,
  ReconciliationStatusQueryDto,
} from "./dto.js";
import { SettlementApplicationError } from "./errors.js";
import {
  freezeCurrencyDto,
  moneyFromDto,
  moneyToDto,
  movementToDto,
  reconciliationToDto,
} from "./mappers.js";
import type { SettlementUnitOfWork } from "./ports.js";

interface MovementKey {
  readonly date: string;
  readonly kind: "payment" | "receipt";
  readonly id: string;
}

interface MovementRow {
  readonly key: MovementKey;
  readonly dto: MovementDto;
}

interface AvailabilityRow {
  readonly key: MovementKey;
  readonly dto: MovementAvailabilityDto;
}

/** Consultas de solo lectura sobre saldo derivado, movimientos, disponibilidad y conciliacion. */
export class SettlementQueries {
  private constructor() {}

  static async derivedBalance(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    query: DerivedBalanceQueryDto,
  ): Promise<DerivedBalanceDto> {
    const authorized = CompanyScope.from(scope);
    requireQueryObject(query);
    const obligationAmount = moneyFromDto(query.obligationAmount);
    const noteAmounts = parseNoteAmounts(query.noteAmounts);
    return unitOfWork.runRead(authorized, async (tx) => {
      const allocations = await tx.allocations.listByObligation(query.obligationId);
      const cancellations = await tx.cancellations.list();
      const balance = DerivedBalance.compute({
        obligationId: query.obligationId,
        obligationAmount,
        noteAmounts,
        allocations,
        cancellations,
      });
      return Object.freeze({
        obligationId: query.obligationId,
        balance: moneyToDto(balance),
      });
    });
  }

  static async movements(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    query: MovementsQueryDto = {},
  ): Promise<MovementsPageDto> {
    const authorized = CompanyScope.from(scope);
    requireQueryObject(query);
    const limit = PaginationRules.limit(query.limit);
    const cursorToken = PaginationRules.cursor(query.cursor);
    const cursor = cursorToken === null ? null : decodeMovementCursor(cursorToken);
    return unitOfWork.runRead(authorized, async (tx) => {
      const payments = await tx.payments.list();
      const receipts = await tx.receipts.list();
      const cancellations = await tx.cancellations.list();
      const rows: readonly MovementRow[] = [
        ...payments.map((payment) => paymentRow(payment, cancellations)),
        ...receipts.map((receipt) => receiptRow(receipt, cancellations)),
      ].toSorted((left, right) => compareMovementKey(left.key, right.key));
      const remaining =
        cursor === null ? rows : rows.filter((row) => compareMovementKey(row.key, cursor) > 0);
      const page = remaining.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor =
        remaining.length > limit && last !== undefined ? encodeMovementCursor(last.key) : null;
      return Object.freeze({
        items: Object.freeze(page.map((row) => row.dto)),
        nextCursor,
      });
    });
  }

  static async movementAvailability(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    query: MovementAvailabilityQueryDto = {},
  ): Promise<readonly MovementAvailabilityDto[]> {
    const authorized = CompanyScope.from(scope);
    requireQueryObject(query);
    const kindFilter = query.kind;
    if (kindFilter !== undefined && kindFilter !== "payment" && kindFilter !== "receipt") {
      throw SettlementApplicationError.invalidQuery("kind must be payment or receipt");
    }
    if (query.partyId !== undefined && !TextRules.isNonEmptyText(query.partyId)) {
      throw SettlementApplicationError.invalidQuery("partyId must be a non-empty string");
    }
    const advanceOnly = query.advanceOnly ?? false;
    if (typeof advanceOnly !== "boolean") {
      throw SettlementApplicationError.invalidQuery("advanceOnly must be a boolean");
    }
    return unitOfWork.runRead(authorized, async (tx) => {
      const payments = await tx.payments.list();
      const receipts = await tx.receipts.list();
      const allocations = await tx.allocations.list();
      const cancellations = await tx.cancellations.list();
      const rows: AvailabilityRow[] = [
        ...payments.map((payment) => paymentAvailabilityRow(payment, allocations, cancellations)),
        ...receipts.map((receipt) => receiptAvailabilityRow(receipt, allocations, cancellations)),
      ]
        .filter(
          (row) =>
            (kindFilter === undefined || row.dto.kind === kindFilter) &&
            (query.partyId === undefined || row.dto.partyId === query.partyId) &&
            (!advanceOnly || row.dto.isAdvance),
        )
        .toSorted((left, right) => compareMovementKey(left.key, right.key));
      return Object.freeze(rows.map((row) => row.dto));
    });
  }

  static async reconciliationStatus(
    unitOfWork: SettlementUnitOfWork,
    scope: CompanyScope,
    query: ReconciliationStatusQueryDto,
  ): Promise<ReconciliationStatusDto> {
    const authorized = CompanyScope.from(scope);
    requireQueryObject(query);
    const targetKind = ReconciliationRules.targetKind(query.targetKind);
    const targetId = ReconciliationRules.targetId(query.targetId);
    return unitOfWork.runRead(authorized, async (tx) => {
      const reconciliations = await tx.reconciliations.listByTarget(targetKind, targetId);
      const record = reconciliations[0] ?? null;
      return Object.freeze({
        targetKind,
        targetId,
        reconciled: ReconciliationRules.isReconciled(reconciliations, targetKind, targetId),
        reconciliation: record === null ? null : reconciliationToDto(record),
      });
    });
  }
}

function requireQueryObject(value: unknown): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw SettlementApplicationError.invalidQuery("query input must be an object");
  }
}

function parseNoteAmounts(value: unknown): readonly Money[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw SettlementApplicationError.invalidQuery("noteAmounts must be an array");
  }
  return value.map((note) => moneyFromDto(note));
}

function paymentRow(payment: Payment, cancellations: readonly Cancellation[]): MovementRow {
  const state = payment.isCancelled(cancellations) ? "cancelled" : payment.state;
  return {
    key: movementKey("payment", payment.date, payment.id.value),
    dto: movementToDto("payment", payment, state),
  };
}

function receiptRow(receipt: Receipt, cancellations: readonly Cancellation[]): MovementRow {
  const state = receipt.isCancelled(cancellations) ? "cancelled" : receipt.state;
  return {
    key: movementKey("receipt", receipt.date, receipt.id.value),
    dto: movementToDto("receipt", receipt, state),
  };
}

function paymentAvailabilityRow(
  payment: Payment,
  allocations: readonly AllocationRecord[],
  cancellations: readonly Cancellation[],
): AvailabilityRow {
  const available = payment.availableAmount(allocations, cancellations);
  const cancelled = payment.isCancelled(cancellations);
  const dto: MovementAvailabilityDto = Object.freeze({
    kind: "payment",
    id: payment.id.value,
    partyId: payment.partyId,
    date: payment.date,
    currency: freezeCurrencyDto(payment.currency.toJSON()),
    amount: moneyToDto(payment.amount),
    availableAmount: moneyToDto(available),
    isAdvance: payment.isAdvance(allocations, cancellations),
    state: cancelled ? "cancelled" : payment.state,
  });
  return { key: movementKey("payment", payment.date, payment.id.value), dto };
}

function receiptAvailabilityRow(
  receipt: Receipt,
  allocations: readonly AllocationRecord[],
  cancellations: readonly Cancellation[],
): AvailabilityRow {
  const available = receipt.availableAmount(allocations, cancellations);
  const cancelled = receipt.isCancelled(cancellations);
  const dto: MovementAvailabilityDto = Object.freeze({
    kind: "receipt",
    id: receipt.id.value,
    partyId: receipt.partyId,
    date: receipt.date,
    currency: freezeCurrencyDto(receipt.currency.toJSON()),
    amount: moneyToDto(receipt.amount),
    availableAmount: moneyToDto(available),
    isAdvance: receipt.isAdvance(allocations, cancellations),
    state: cancelled ? "cancelled" : receipt.state,
  });
  return { key: movementKey("receipt", receipt.date, receipt.id.value), dto };
}

function movementKey(kind: "payment" | "receipt", date: string, id: string): MovementKey {
  return { date, kind, id };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareMovementKey(left: MovementKey, right: MovementKey): number {
  return (
    compareText(left.date, right.date) ||
    compareText(left.kind, right.kind) ||
    compareText(left.id, right.id)
  );
}

function encodeMovementCursor(key: MovementKey): string {
  return encodeURIComponent(JSON.stringify([key.date, key.kind, key.id]));
}

function decodeMovementCursor(raw: string): MovementKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeURIComponent(raw));
  } catch {
    throw PaginationError.invalidCursor();
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) {
    throw PaginationError.invalidCursor();
  }
  const [date, kind, id] = parsed;
  if (typeof date !== "string" || !DateRules.isIsoDate(date)) {
    throw PaginationError.invalidCursor();
  }
  if (kind !== "payment" && kind !== "receipt") {
    throw PaginationError.invalidCursor();
  }
  if (!TextRules.isNonEmptyText(id)) {
    throw PaginationError.invalidCursor();
  }
  return movementKey(kind, date, id);
}
