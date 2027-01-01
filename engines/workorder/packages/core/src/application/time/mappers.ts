import type { TimeEntry, TimePeriod } from "../../domain/index.js";
import type { TimeEntryDto, TimeEntryViewDto, TimePeriodDto } from "./dto.js";

const iso = (ms: number) => new Date(ms).toISOString();

const periodToDto = ({ from, to }: TimePeriod): TimePeriodDto => ({
  from: iso(from),
  ...(to === undefined ? {} : { to: iso(to) }),
});

export function timeEntryToDto(entry: TimeEntry): TimeEntryDto {
  return {
    id: entry.id.value,
    orderId: entry.orderId.value,
    lineId: entry.lineId.value,
    technicianId: entry.technicianId,
    source: entry.source,
    status: entry.status,
    version: entry.version,
    periods: entry.periods.map(periodToDto),
    corrections: entry.corrections.map(({ periods, reason, actorId, at }) => ({
      periods: periods.map(periodToDto),
      reason,
      actorId,
      at: iso(at),
    })),
    createdBy: entry.createdBy,
    createdAt: iso(entry.createdAt),
  };
}

export function timeEntryToView(entry: TimeEntry, at: Date): TimeEntryViewDto {
  return { ...timeEntryToDto(entry), elapsedMs: entry.elapsedMs(at) };
}
