import {
  CompanyScope,
  ORDER_TYPES,
  OrderId,
  OrderNumber,
  TECHNICAL_STATUSES,
} from "../../domain/index.js";
import { pageWindow } from "../shared/pagination/index.js";
import type { CursorPage, PageRequest } from "../shared/index.js";
import type { OrderListFilter, OrderViewDto, WaitedTimeDto } from "./dto.js";
import { WorkOrderApplicationError } from "./errors.js";
import { orderToView } from "./mappers.js";
import type {
  HistoryEntry,
  HistorySubject,
  OrderListCriteria,
  WorkOrderTransaction,
  WorkOrderUnitOfWork,
} from "./ports.js";

/** Consultas de ordenes: nunca mutan y calculan el tiempo contra el reloj del backend. */
export class WorkOrderQueries {
  private constructor() {}

  static async getOrder(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<OrderViewDto | null> {
    const id = new OrderId(orderId);
    return read(unitOfWork, scope, async (tx) => {
      const order = await tx.orders.findById(id);
      return order === null ? null : orderToView(order, tx.clock.now());
    });
  }

  static async getOrderByNumber(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    number: number,
  ): Promise<OrderViewDto | null> {
    return read(unitOfWork, scope, async (tx) => {
      const order = await tx.orders.findByNumber(new OrderNumber(number));
      return order === null ? null : orderToView(order, tx.clock.now());
    });
  }

  /** Ordenadas por numero, que es inmutable: reprogramar no mueve el cursor. */
  static async listOrders(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    filter: OrderListFilter = {},
    page: PageRequest = {},
  ): Promise<CursorPage<OrderViewDto>> {
    const criterion = normalizeFilter(filter);
    const { companyId } = CompanyScope.from(scope);
    const window = pageWindow(page, { companyId, filter: criterion });
    return read(unitOfWork, scope, async (tx) => {
      const now = tx.clock.now();
      const criteria = toCriteria(criterion, now);
      const found = await tx.orders.list(criteria, window.limit + 1, window.after);
      const visible = found.slice(0, window.limit);
      const last = visible.at(-1);
      return {
        items: visible.map((order) => orderToView(order, now)),
        ...(found.length > window.limit && last !== undefined
          ? { nextCursor: window.encode(last.number.value) }
          : {}),
        ...(window.includeTotal ? { total: await tx.orders.count(criteria) } : {}),
      };
    });
  }

  /** null si la orden no existe en la empresa. */
  static async history(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<readonly HistoryEntry[] | null> {
    return historyOf(unitOfWork, scope, { kind: "order", id: new OrderId(orderId).value });
  }

  static async intakeHistory(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    intakeId: string,
  ): Promise<readonly HistoryEntry[] | null> {
    return historyOf(unitOfWork, scope, { kind: "intake", id: intakeId });
  }

  static async waitedTime(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<WaitedTimeDto | null> {
    const id = new OrderId(orderId);
    return read(unitOfWork, scope, async (tx) => {
      const order = await tx.orders.findById(id);
      return order === null ? null : { orderId, waitedMs: order.waitedMs(tx.clock.now()) };
    });
  }
}

async function read<T>(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  work: (tx: WorkOrderTransaction) => Promise<T>,
): Promise<T> {
  return unitOfWork.runRead(CompanyScope.from(scope), work);
}

/** Todo sujeto existente tiene al menos la entrada de su apertura. */
function historyOf(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  subject: HistorySubject,
): Promise<readonly HistoryEntry[] | null> {
  return read(unitOfWork, scope, async (tx) => {
    const entries = await tx.history.list(subject);
    return entries.length === 0 ? null : entries;
  });
}

/** Lee cada campo soportado, tambien si es un getter, y descarta los ausentes. */
function normalizeFilter(filter: OrderListFilter): OrderListFilter {
  const invalid = (detail: string) => WorkOrderApplicationError.invalidQuery(detail);
  if (typeof filter !== "object" || filter === null) throw invalid("filter must be an object");
  const { type, partyId, intakeId, originalOrderId } = filter;
  const { technicalStatus, overdue, maxRemainingMs } = filter;
  if (type !== undefined && !ORDER_TYPES.includes(type)) throw invalid("unknown order type");
  if (technicalStatus !== undefined && !TECHNICAL_STATUSES.includes(technicalStatus)) {
    throw invalid("unknown technical status");
  }
  if (overdue !== undefined && typeof overdue !== "boolean") {
    throw invalid("overdue must be a boolean");
  }
  if (maxRemainingMs !== undefined && !Number.isSafeInteger(maxRemainingMs)) {
    throw invalid("maxRemainingMs must be an integer");
  }
  const identity = { type, partyId, intakeId, originalOrderId };
  const fields = { ...identity, technicalStatus, overdue, maxRemainingMs };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function toCriteria(filter: OrderListFilter, now: Date): OrderListCriteria {
  const { overdue, maxRemainingMs, ...criteria } = filter;
  const byDeadline = overdue !== undefined || maxRemainingMs !== undefined;
  return {
    ...criteria,
    ...(byDeadline ? { closed: false } : {}),
    ...(overdue === true ? { promisedBefore: now } : {}),
    ...(overdue === false ? { promisedAtOrAfter: now } : {}),
    ...(maxRemainingMs === undefined
      ? {}
      : { promisedAtOrBefore: deadlineWithin(now, maxRemainingMs) }),
  };
}

/** Acota al rango de Date: fuera de el la comparacion descartaria todas las ordenes. */
function deadlineWithin(now: Date, remainingMs: number): Date {
  const limit = 8.64e15;
  return new Date(Math.max(-limit, Math.min(limit, now.getTime() + remainingMs)));
}
