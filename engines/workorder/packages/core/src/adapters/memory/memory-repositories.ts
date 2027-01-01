import { OrderNumber } from "../../domain/index.js";
import type { WorkOrder } from "../../domain/index.js";
import type {
  HistoryEntry,
  HistoryRepository,
  IntakeRepository,
  OrderListCriteria,
  OrderNumberSequence,
  OrderRepository,
} from "../../application/index.js";
import { WorkOrderApplicationError } from "../../application/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

function matches(order: WorkOrder, criteria: OrderListCriteria): boolean {
  const { type, partyId, intakeId, originalOrderId, technicalStatus, closed } = criteria;
  const { promisedBefore, promisedAtOrAfter, promisedAtOrBefore } = criteria;
  return (
    (type === undefined || order.type === type) &&
    (partyId === undefined || order.customer?.partyId === partyId) &&
    (intakeId === undefined || order.intakeId?.value === intakeId) &&
    (originalOrderId === undefined || order.originalOrderId?.value === originalOrderId) &&
    (closed === undefined || order.closed === closed) &&
    (technicalStatus === undefined || order.technicalStatus === technicalStatus) &&
    (promisedBefore === undefined || order.promisedAt < promisedBefore) &&
    (promisedAtOrAfter === undefined || order.promisedAt >= promisedAtOrAfter) &&
    (promisedAtOrBefore === undefined || order.promisedAt <= promisedAtOrBefore)
  );
}

/** Una salida entra como cosa una sola vez en toda la empresa (S34). */
function requireUnusedOrigins(state: MemoryCompanyState, order: WorkOrder): void {
  const key = ({ origin }: WorkOrder["items"][number]) =>
    origin === undefined ? undefined : JSON.stringify([origin.orderId, origin.outputId]);
  const used = new Set(
    [...state.orders.values()]
      .filter((other) => other.id.value !== order.id.value)
      .flatMap((other) => other.items.map(key)),
  );
  for (const origin of order.items.map(key)) {
    if (origin === undefined) continue;
    if (used.has(origin)) throw WorkOrderApplicationError.originAlreadyUsed();
    used.add(origin);
  }
}

export function createMemoryOrderRepository(state: MemoryCompanyState): OrderRepository {
  const select = (criteria: OrderListCriteria) =>
    [...state.orders.values()]
      .filter((order) => matches(order, criteria))
      .toSorted((left, right) => left.number.value - right.number.value);
  const byNumber = (number: OrderNumber) =>
    [...state.orders.values()].find((order) => order.number.equals(number)) ?? null;
  return {
    async insert(order) {
      if (state.orders.has(order.id.value)) return false;
      if (byNumber(order.number) !== null) throw WorkOrderApplicationError.numberTaken();
      requireUnusedOrigins(state, order);
      state.orders.set(order.id.value, order);
      return true;
    },
    async update(order, expectedRevision) {
      const current = state.orders.get(order.id.value);
      if (current?.revision !== expectedRevision) return false;
      if (!current.number.equals(order.number)) throw WorkOrderApplicationError.numberImmutable();
      requireUnusedOrigins(state, order);
      state.orders.set(order.id.value, order);
      return true;
    },
    async findById(id) {
      return state.orders.get(id.value) ?? null;
    },
    // Las transacciones en memoria ya estan serializadas.
    async findForUpdate(id) {
      return state.orders.get(id.value) ?? null;
    },
    async findByNumber(number) {
      return byNumber(number);
    },
    async list(criteria, limit, afterNumber = 0) {
      return select(criteria)
        .filter((order) => order.number.value > afterNumber)
        .slice(0, limit);
    },
    async count(criteria) {
      return select(criteria).length;
    },
  };
}

export function createMemoryIntakeRepository(state: MemoryCompanyState): IntakeRepository {
  return {
    async insert(intake) {
      if (state.intakes.has(intake.id.value)) return false;
      state.intakes.set(intake.id.value, intake);
      return true;
    },
    async findById(id) {
      return state.intakes.get(id.value) ?? null;
    },
  };
}

export function createMemoryNumberSequence(state: MemoryCompanyState): OrderNumberSequence {
  return {
    async next() {
      state.lastNumber += 1;
      return new OrderNumber(state.lastNumber);
    },
  };
}

export function createMemoryHistoryRepository(state: MemoryCompanyState): HistoryRepository {
  return {
    async append(entry) {
      state.history.push(JSON.stringify(entry));
    },
    async list(subject) {
      return state.history
        .map((text) => JSON.parse(text) as HistoryEntry)
        .filter((entry) => entry.subject.kind === subject.kind && entry.subject.id === subject.id)
        .map((entry) => Object.freeze(entry));
    },
  };
}
