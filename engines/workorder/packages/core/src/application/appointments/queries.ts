import { APPOINTMENT_STATUSES, AppointmentId, CompanyScope } from "../../domain/index.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import { pageWindow } from "../shared/pagination/index.js";
import type { CursorPage, PageRequest } from "../shared/index.js";
import type { AppointmentDto, AppointmentListFilter } from "./dto.js";
import { appointmentToDto } from "./mappers.js";
import type { AppointmentListCriteria } from "./ports.js";

export class AppointmentQueries {
  private constructor() {}

  /** null si el turno no existe en la empresa. */
  static async getAppointment(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    appointmentId: string,
  ): Promise<AppointmentDto | null> {
    const id = new AppointmentId(appointmentId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const appointment = await tx.appointments.findById(id);
      return appointment === null ? null : appointmentToDto(appointment);
    });
  }

  /** En orden de creacion: la posicion del cursor no cambia al reprogramar. */
  static async listAppointments(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    filter: AppointmentListFilter = {},
    page: PageRequest = {},
  ): Promise<CursorPage<AppointmentDto>> {
    const criteria = normalizeFilter(filter);
    const { companyId } = CompanyScope.from(scope);
    const window = pageWindow(page, {
      companyId,
      list: "appointments",
      filter: {
        ...criteria,
        ...(criteria.from === undefined ? {} : { from: criteria.from.toISOString() }),
        ...(criteria.to === undefined ? {} : { to: criteria.to.toISOString() }),
      },
    });
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const found = await tx.appointments.list(criteria, window.limit + 1, window.after);
      const visible = found.slice(0, window.limit);
      const last = visible.at(-1);
      return {
        items: visible.map(({ appointment }) => appointmentToDto(appointment)),
        ...(found.length > window.limit && last !== undefined
          ? { nextCursor: window.encode(last.position) }
          : {}),
        ...(window.includeTotal ? { total: await tx.appointments.count(criteria) } : {}),
      };
    });
  }
}

function normalizeFilter(filter: AppointmentListFilter): AppointmentListCriteria {
  const invalid = (detail: string) => WorkOrderApplicationError.invalidQuery(detail);
  if (typeof filter !== "object" || filter === null) throw invalid("filter must be an object");
  const { orderId, lineId, technicianId, status } = filter;
  for (const value of [orderId, lineId, technicianId]) {
    if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
      throw invalid("ids must be non-empty strings");
    }
  }
  if (status !== undefined && !APPOINTMENT_STATUSES.includes(status)) {
    throw invalid("unknown appointment status");
  }
  const instant = (value: unknown) => {
    if (value === undefined) return undefined;
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw invalid("from and to must be valid dates");
    }
    return new Date(value.getTime());
  };
  const from = instant(filter.from);
  const to = instant(filter.to);
  if (from !== undefined && to !== undefined && to <= from) {
    throw invalid("from must be earlier than to");
  }
  const fields = { orderId, lineId, technicianId, status, from, to };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
