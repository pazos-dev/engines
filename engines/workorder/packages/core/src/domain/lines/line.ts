import type { Decimal } from "@pazos-dev/money";
import { InstantRules } from "../shared/rules/instant.js";
import { ItemId } from "../items/index.js";
import type {
  CreateLineDto,
  HoldPeriod,
  LineScopeDto,
  LineStep,
  ServiceRef,
  StepDto,
} from "./dto.js";
import { LineError } from "./errors.js";
import { LineRules } from "./rules.js";
import type { LineStatus } from "./rules.js";
import { LineId } from "./value-objects/line-id.js";

interface LineState {
  readonly id: LineId;
  readonly description: string;
  readonly quantity: Decimal;
  readonly service: ServiceRef | undefined;
  readonly itemIds: readonly ItemId[];
  readonly steps: readonly LineStep[];
  readonly assignees: readonly string[];
  readonly status: LineStatus;
  readonly revision: number;
  readonly reason: string | undefined;
  readonly heldFrom: LineStatus | undefined;
  readonly holds: readonly HoldPeriod[];
}

/** Linea de trabajo inmutable: cada operacion devuelve otra o falla segun la tabla de R1. */
export class Line {
  readonly id: LineId;
  readonly description: string;
  readonly quantity: Decimal;
  readonly service: ServiceRef | undefined;
  readonly itemIds: readonly ItemId[];
  readonly steps: readonly LineStep[];
  readonly assignees: readonly string[];
  readonly status: LineStatus;
  readonly revision: number;
  /** Motivo de la espera o cancelacion vigente. */
  readonly reason: string | undefined;
  /** Estado al que vuelve una linea en espera. */
  readonly heldFrom: LineStatus | undefined;
  readonly holds: readonly HoldPeriod[];

  private constructor(state: LineState) {
    this.id = state.id;
    this.description = state.description;
    this.quantity = state.quantity;
    this.service = state.service;
    this.itemIds = state.itemIds;
    this.steps = state.steps;
    this.assignees = state.assignees;
    this.status = state.status;
    this.revision = state.revision;
    this.reason = state.reason;
    this.heldFrom = state.heldFrom;
    this.holds = state.holds;
    Object.freeze(this);
  }

  static create(dto: CreateLineDto): Line {
    return new Line({
      id: new LineId(dto.id),
      description: LineRules.requireDescription(dto.description),
      quantity: LineRules.requireQuantity(dto.quantity),
      service: dto.service === undefined ? undefined : LineRules.requireService(dto.service),
      itemIds: parseItemIds(dto.itemIds ?? []),
      steps: LineRules.requireSteps(dto.steps ?? []),
      assignees: LineRules.requireAssignees(dto.assignees ?? []),
      status: "pending",
      revision: 1,
      reason: undefined,
      heldFrom: undefined,
      holds: Object.freeze([]),
    });
  }

  /** Tiempo ya esperado; la espera en curso se cuenta recien al salir de on_hold. */
  get waitedMs(): number {
    return this.holds.reduce(
      (total, { from, to }) => total + (to === undefined ? 0 : to - from),
      0,
    );
  }

  get heldSince(): Date | undefined {
    const last = this.holds.at(-1);
    return last === undefined || last.to !== undefined ? undefined : new Date(last.from);
  }

  authorize(): Line {
    this.requireStatus("authorize", "pending");
    return this.moveTo("authorized");
  }

  start(): Line {
    this.requireStatus("start", "authorized");
    return this.moveTo("in_progress");
  }

  complete(): Line {
    this.requireStatus("complete", "in_progress");
    return this.moveTo("done");
  }

  hold(reason: string, at: Date): Line {
    this.requireStatus("hold", "authorized", "in_progress");
    const from = requireHoldInstant(at, this.holds.at(-1)?.to);
    return new Line({
      ...this.state(),
      status: "on_hold",
      reason: LineRules.requireReason(reason),
      heldFrom: this.status,
      holds: Object.freeze([...this.holds, Object.freeze({ from, to: undefined })]),
    });
  }

  resume(at: Date): Line {
    if (this.status !== "on_hold" || this.heldFrom === undefined) {
      throw LineError.invalidTransition(this.status, "resume");
    }
    return this.moveTo(this.heldFrom, undefined, this.closeHold(at));
  }

  cancel(reason: string, at: Date): Line {
    this.requireStatus("cancel", "pending", "authorized", "in_progress", "on_hold");
    return this.moveTo("cancelled", LineRules.requireReason(reason), this.closeHold(at));
  }

  /** Rechazo del cliente: solo sobre una linea sin decidir (R2). */
  reject(reason: string, at: Date): Line {
    this.requireStatus("reject", "pending");
    return this.cancel(reason, at);
  }

  /** Sube la revision y devuelve la linea a pending: lo nuevo hay que autorizarlo (R2). */
  changeScope(scope: LineScopeDto, at: Date): Line {
    // Pasar de done a pending exige una orden reabierta (R1), que todavia no existe.
    if (this.status === "done") {
      throw LineError.requiresReopening();
    }
    this.requireStatus("change the scope of", "pending", "authorized", "in_progress", "on_hold");
    const { description, quantity, service } = scope;
    if (description === undefined && quantity === undefined && service === undefined) {
      throw LineError.invalidScope();
    }
    return new Line({
      ...this.state(),
      description:
        description === undefined ? this.description : LineRules.requireDescription(description),
      quantity: quantity === undefined ? this.quantity : LineRules.requireQuantity(quantity),
      service:
        service === undefined
          ? this.service
          : service === null
            ? undefined
            : LineRules.requireService(service),
      status: "pending",
      revision: this.revision + 1,
      reason: undefined,
      heldFrom: undefined,
      holds: this.closeHold(at),
    });
  }

  workOn(itemIds: readonly string[]): Line {
    this.requireNotCancelled("change the items of");
    return new Line({ ...this.state(), itemIds: parseItemIds(itemIds) });
  }

  assign(actorIds: readonly string[]): Line {
    this.requireNotCancelled("assign");
    return new Line({ ...this.state(), assignees: LineRules.requireAssignees(actorIds) });
  }

  withSteps(steps: readonly StepDto[]): Line {
    this.requireNotCancelled("change the steps of");
    return new Line({ ...this.state(), steps: LineRules.requireSteps(steps) });
  }

  checkStep(stepId: string, done: boolean): Line {
    this.requireNotCancelled("check a step of");
    if (!this.steps.some((step) => step.id === stepId)) {
      throw LineError.unknownStep();
    }
    return this.withSteps(
      this.steps.map((step) => (step.id === stepId ? { ...step, done } : step)),
    );
  }

  private requireStatus(action: string, ...from: readonly LineStatus[]): void {
    if (!from.includes(this.status)) {
      throw LineError.invalidTransition(this.status, action);
    }
  }

  private requireNotCancelled(action: string): void {
    if (this.status === "cancelled") {
      throw LineError.invalidTransition(this.status, action);
    }
  }

  private moveTo(status: LineStatus, reason?: string, holds = this.holds): Line {
    return new Line({ ...this.state(), status, reason, heldFrom: undefined, holds });
  }

  /** Cierra la espera en curso, si la hay; el instante se valida siempre. */
  private closeHold(at: Date): readonly HoldPeriod[] {
    const from = this.heldSince?.getTime();
    const to = requireHoldInstant(at, from);
    return from === undefined
      ? this.holds
      : Object.freeze([...this.holds.slice(0, -1), Object.freeze({ from, to })]);
  }

  private state(): LineState {
    return { ...this };
  }
}

function requireHoldInstant(at: Date, notBefore: number | undefined): number {
  const time = InstantRules.requireInstant(at, () => LineError.invalidInstant()).getTime();
  if (notBefore !== undefined && time < notBefore) {
    throw LineError.invalidInstant();
  }
  return time;
}

function parseItemIds(values: readonly string[]): readonly ItemId[] {
  return Object.freeze([...new Set(values)].map((value) => new ItemId(value)));
}
