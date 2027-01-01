import { CompanyScope, OrderId, TimeEntryId } from "../../domain/index.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import { pageWindow } from "../shared/pagination/index.js";
import type { CursorPage, PageRequest } from "../shared/index.js";
import type { OrderTimeDto, TechnicianTimeDto, TimeEntryViewDto, TimeListFilter } from "./dto.js";
import { timeEntryToView } from "./mappers.js";

/** Consultas de tiempo: lo que corre se calcula contra el reloj del backend. */
export class TimeQueries {
  private constructor() {}

  /** null si la carga no existe en la empresa. */
  static async getTimeEntry(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    entryId: string,
  ): Promise<TimeEntryViewDto | null> {
    const id = new TimeEntryId(entryId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const entry = await tx.timeEntries.findById(id);
      return entry === null ? null : timeEntryToView(entry, tx.clock.now());
    });
  }

  /** En orden de creacion. */
  static async listTimeEntries(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    filter: TimeListFilter = {},
    page: PageRequest = {},
  ): Promise<CursorPage<TimeEntryViewDto>> {
    const criteria = normalizeFilter(filter);
    const { companyId } = CompanyScope.from(scope);
    const window = pageWindow(page, { companyId, list: "time-entries", filter: criteria });
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const now = tx.clock.now();
      const found = await tx.timeEntries.list(criteria, window.limit + 1, window.after);
      const visible = found.slice(0, window.limit);
      const last = visible.at(-1);
      return {
        items: visible.map(({ entry }) => timeEntryToView(entry, now)),
        ...(found.length > window.limit && last !== undefined
          ? { nextCursor: window.encode(last.position) }
          : {}),
        ...(window.includeTotal ? { total: await tx.timeEntries.count(criteria) } : {}),
      };
    });
  }

  /** Totales de la orden, por linea y por tecnico; null si la orden no existe en la empresa. */
  static async orderTime(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<OrderTimeDto | null> {
    const id = new OrderId(orderId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const order = await tx.orders.findById(id);
      if (order === null) return null;
      const now = tx.clock.now();
      const byLine = new Map<string, number>();
      const byTechnician = new Map<string, number>();
      let totalMs = 0;
      const add = (totals: Map<string, number>, key: string, ms: number) =>
        totals.set(key, (totals.get(key) ?? 0) + ms);
      for (const entry of await tx.timeEntries.listByOrder(id)) {
        const ms = entry.elapsedMs(now);
        totalMs += ms;
        add(byLine, entry.lineId.value, ms);
        add(byTechnician, entry.technicianId, ms);
      }
      return {
        orderId,
        totalMs,
        lines: order.lines.flatMap(({ id: { value: lineId } }) => {
          const ms = byLine.get(lineId);
          return ms === undefined ? [] : [{ lineId, totalMs: ms }];
        }),
        technicians: [...byTechnician.keys()].toSorted().map((technicianId) => ({
          technicianId,
          totalMs: byTechnician.get(technicianId) ?? 0,
        })),
      };
    });
  }

  /** Total de un tecnico en todas las ordenes de la empresa; las horas superpuestas suman. */
  static async technicianTime(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    technicianId: string,
  ): Promise<TechnicianTimeDto> {
    const criteria = normalizeFilter({ technicianId });
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => ({
      technicianId,
      totalMs: await tx.timeEntries.sumMs(criteria, tx.clock.now()),
    }));
  }
}

function normalizeFilter(filter: TimeListFilter): TimeListFilter {
  const invalid = (detail: string) => WorkOrderApplicationError.invalidQuery(detail);
  if (typeof filter !== "object" || filter === null) throw invalid("filter must be an object");
  const { orderId, lineId, technicianId, open } = filter;
  for (const value of [orderId, lineId, technicianId]) {
    if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
      throw invalid("ids must be non-empty strings");
    }
  }
  if (open !== undefined && typeof open !== "boolean") throw invalid("open must be a boolean");
  const fields = { orderId, lineId, technicianId, open };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
