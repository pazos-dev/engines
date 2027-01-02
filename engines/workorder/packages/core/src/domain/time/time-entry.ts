import { LineId } from "../lines/value-objects/line-id.js";
import { OrderId } from "../orders/value-objects/order-id.js";
import { TextRules } from "../shared/rules/text.js";
import type {
  ManualTimeDto,
  StoredTimeEntryDto,
  TimeCorrection,
  TimeCorrectionDto,
  TimeEntrySource,
  TimeEntryStatus,
  TimeEntryTargetDto,
  TimePeriod,
} from "./dto.js";
import { TimeEntryError } from "./errors.js";
import { TimeRules } from "./rules.js";
import { TimeEntryId } from "./value-objects/time-entry-id.js";

interface TimeEntryState {
  readonly id: TimeEntryId;
  readonly orderId: OrderId;
  readonly lineId: LineId;
  readonly technicianId: string;
  readonly source: TimeEntrySource;
  readonly status: TimeEntryStatus;
  readonly periods: readonly TimePeriod[];
  readonly corrections: readonly TimeCorrection[];
  readonly createdBy: string;
  readonly createdAt: number;
  readonly version: number;
}

/**
 * Tiempo de un tecnico sobre una linea (S26). Cronometro: corriendo, pausado o cortado; un cortado
 * no se reanuda (R8) y se ajusta con correcciones que solo se agregan. Las horas de distintas cargas
 * pueden superponerse.
 */
export class TimeEntry {
  readonly id: TimeEntryId;
  readonly orderId: OrderId;
  readonly lineId: LineId;
  readonly technicianId: string;
  readonly source: TimeEntrySource;
  readonly status: TimeEntryStatus;
  /** Lo medido o cargado; una correccion no lo cambia. */
  readonly periods: readonly TimePeriod[];
  readonly corrections: readonly TimeCorrection[];
  readonly createdBy: string;
  readonly createdAt: number;
  /** Sube con cada cambio; es la que un comando compara con su expectedVersion. */
  readonly version: number;

  private constructor(state: TimeEntryState) {
    this.id = state.id;
    this.orderId = state.orderId;
    this.lineId = state.lineId;
    this.technicianId = state.technicianId;
    this.source = state.source;
    this.status = state.status;
    this.periods = state.periods;
    this.corrections = state.corrections;
    this.createdBy = state.createdBy;
    this.createdAt = state.createdAt;
    this.version = state.version;
    Object.freeze(this);
  }

  /** Inicia un cronometro. */
  static start(dto: TimeEntryTargetDto): TimeEntry {
    const at = TimeRules.requireTime(dto.at);
    return new TimeEntry({
      ...target(dto, at),
      source: "stopwatch",
      status: "running",
      periods: Object.freeze([Object.freeze({ from: at })]),
    });
  }

  /** Carga a mano un periodo ya trabajado. */
  static manual(dto: ManualTimeDto): TimeEntry {
    const at = TimeRules.requireTime(dto.at);
    return new TimeEntry({
      ...target(dto, at),
      source: "manual",
      status: "stopped",
      periods: TimeRules.requireWorked([dto], at),
    });
  }

  /** Reconstruccion desde lo guardado; solo la usan los adaptadores. */
  static rehydrate(stored: StoredTimeEntryDto): TimeEntry {
    TimeRules.requireStored(stored);
    return new TimeEntry({
      ...stored,
      id: new TimeEntryId(stored.id),
      orderId: new OrderId(stored.orderId),
      lineId: new LineId(stored.lineId),
      periods: Object.freeze(stored.periods.map((period) => Object.freeze({ ...period }))),
      corrections: Object.freeze(
        stored.corrections.map((correction) =>
          Object.freeze({
            ...correction,
            periods: Object.freeze(
              correction.periods.map((period) => Object.freeze({ ...period })),
            ),
          }),
        ),
      ),
    });
  }

  /** Lo que cuenta: la ultima correccion o, sin correcciones, lo medido. */
  get effectivePeriods(): readonly TimePeriod[] {
    return this.corrections.at(-1)?.periods ?? this.periods;
  }

  /** Abierta, o con tiempo que cuenta: una correccion que la deja en nada la saca (R2). */
  get countsAsWork(): boolean {
    return (
      this.status !== "stopped" ||
      this.effectivePeriods.some(({ from, to }) => to !== undefined && to > from)
    );
  }

  requireVersion(expected: number): void {
    if (expected !== this.version) {
      throw TimeEntryError.staleVersion(expected, this.version);
    }
  }

  elapsedMs(at: Date): number {
    return TimeRules.totalMs(this.effectivePeriods, TimeRules.requireTime(at));
  }

  pause(at: Date): TimeEntry {
    this.requireStatus("pause", "running");
    return this.change({ status: "paused", periods: this.closeRunning(at) });
  }

  resume(at: Date): TimeEntry {
    this.requireStatus("resume", "paused");
    const from = TimeRules.requireTime(at, this.periods.at(-1)?.to);
    return this.change({
      status: "running",
      periods: Object.freeze([...this.periods, Object.freeze({ from })]),
    });
  }

  stop(at: Date): TimeEntry {
    this.requireStatus("stop", "running", "paused");
    const periods = this.status === "running" ? this.closeRunning(at) : this.periods;
    return this.change({ status: "stopped", periods });
  }

  correct(dto: TimeCorrectionDto): TimeEntry {
    if (this.status !== "stopped") throw TimeEntryError.notStopped();
    const at = TimeRules.requireTime(dto.at);
    const correction = Object.freeze({
      periods: TimeRules.requireWorked(dto.periods, at),
      reason: TextRules.requireText(dto.reason, () => TimeEntryError.reasonRequired()),
      actorId: TextRules.requireText(dto.actorId, () => TimeEntryError.invalid()),
      at,
    });
    return this.change({ corrections: Object.freeze([...this.corrections, correction]) });
  }

  private requireStatus(action: string, ...from: readonly TimeEntryStatus[]): void {
    if (!from.includes(this.status)) {
      throw TimeEntryError.invalidTransition(this.status, action);
    }
  }

  private closeRunning(at: Date): readonly TimePeriod[] {
    const from = this.periods.at(-1)?.from;
    const to = TimeRules.requireTime(at, from);
    return Object.freeze([...this.periods.slice(0, -1), Object.freeze({ from: from ?? to, to })]);
  }

  private change(changes: Partial<TimeEntryState>): TimeEntry {
    return new TimeEntry({ ...this, ...changes, version: this.version + 1 });
  }
}

function target(dto: TimeEntryTargetDto, at: number) {
  const invalid = () => TimeEntryError.invalid();
  return {
    id: new TimeEntryId(dto.id),
    orderId: new OrderId(dto.orderId),
    lineId: new LineId(dto.lineId),
    technicianId: TextRules.requireText(dto.technicianId, invalid),
    corrections: Object.freeze([]),
    createdBy: TextRules.requireText(dto.actorId, invalid),
    createdAt: at,
    version: 1,
  };
}
