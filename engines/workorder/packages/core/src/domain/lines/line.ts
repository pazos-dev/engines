import { Decimal } from "@pazos-dev/money";
import type { StoredLineDto } from "../orders/rehydration-dto.js";
import { InstantRules } from "../shared/rules/instant.js";
import { ItemId } from "../items/index.js";
import type { MaterialQuantity } from "../materials/dto.js";
import type { MaterialFact } from "../materials/material-fact.js";
import { MaterialError } from "../materials/errors.js";
import { MaterialRules } from "../materials/rules.js";
import type {
  CopiedLineDto,
  CreateLineDto,
  HoldPeriod,
  LineScopeDto,
  LineStep,
  ServiceRef,
  StepDto,
  TemplateRef,
} from "./dto.js";
import { LineError } from "./errors.js";
import { restoredLineState } from "./rehydration.js";
import { LineRules } from "./rules.js";
import type { LineStatus } from "./rules.js";
import { LineId } from "./value-objects/line-id.js";

export interface LineState {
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
  readonly materials: readonly MaterialQuantity[];
  readonly executedQuantity: Decimal;
  readonly consumption: readonly MaterialQuantity[];
  readonly unpublishedFacts: readonly MaterialFact[];
  readonly template: TemplateRef | undefined;
  readonly estimatedMinutes: number | undefined;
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
  /** Materiales previstos, parte del alcance (R2). */
  readonly materials: readonly MaterialQuantity[];
  readonly executedQuantity: Decimal;
  /** Consumo neto registrado por material y unidad. */
  readonly consumption: readonly MaterialQuantity[];
  /** Hechos materiales todavia sin publicar (R5). */
  readonly unpublishedFacts: readonly MaterialFact[];
  /** Origen de una linea copiada de una plantilla; no cambia con el alcance (S25). */
  readonly template: TemplateRef | undefined;
  readonly estimatedMinutes: number | undefined;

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
    this.materials = state.materials;
    this.executedQuantity = state.executedQuantity;
    this.consumption = state.consumption;
    this.unpublishedFacts = state.unpublishedFacts;
    this.template = state.template;
    this.estimatedMinutes = state.estimatedMinutes;
    Object.freeze(this);
  }

  static create(dto: CreateLineDto): Line {
    return new Line({
      id: new LineId(dto?.id),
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
      materials: MaterialRules.requirePlanned(dto.materials === undefined ? [] : dto.materials),
      executedQuantity: Decimal.fromDecimal("0"),
      consumption: Object.freeze([]),
      unpublishedFacts: Object.freeze([]),
      template: undefined,
      estimatedMinutes: undefined,
    });
  }

  /** La linea copiada de una plantilla, con su trazabilidad. */
  static copy(dto: CopiedLineDto): Line {
    const { template, estimatedMinutes } = dto;
    if (estimatedMinutes !== undefined && !LineRules.isEstimate(estimatedMinutes)) {
      throw LineError.invalidTemplate();
    }
    return new Line({
      ...Line.create(dto),
      template: LineRules.requireTemplate(template),
      estimatedMinutes,
    });
  }

  /** `born` es el alcance guardado; los invariantes del ciclo de vida se validan aparte. */
  static rehydrate(stored: StoredLineDto, born: CreateLineDto): Line {
    const { template, estimatedMinutes } = stored;
    if (template === undefined && estimatedMinutes !== undefined) {
      throw LineError.invalidTemplate();
    }
    const line =
      template === undefined
        ? Line.create(born)
        : Line.copy({
            ...born,
            template,
            ...(estimatedMinutes === undefined ? {} : { estimatedMinutes }),
          });
    return new Line(restoredLineState(line, stored));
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
    if (this.executedQuantity.compare(this.quantity) < 0) throw LineError.targetNotReached();
    return this.moveTo("done");
  }

  /** Suma un avance y deja la linea done al alcanzar el objetivo (R4). */
  execute(quantity: Decimal): Line {
    this.requireStatus("execute", "in_progress");
    const executedQuantity = this.executedQuantity.add(LineRules.requireQuantity(quantity));
    const reached = executedQuantity.compare(this.quantity);
    if (reached > 0) throw LineError.exceedsTarget();
    const next = new Line({ ...this.state(), executedQuantity });
    return reached === 0 ? next.complete() : next;
  }

  /** Registra un hecho material; no cambia estado ni revision, en cualquier estado (R2, R5). */
  recordMaterial(fact: MaterialFact): Line {
    // Inventory no puede rechazar un consumo que no recibio: los dos saldrian juntos y el host lo
    // descontaria (S36). Una devolucion si: paso de verdad y sale despues del consumo.
    if (
      fact.kind === "rejected" &&
      this.unpublishedFacts.some((pending) => pending.id.value === fact.reversesFactId)
    ) {
      throw MaterialError.invalidReversal("only a published consumption can be rejected");
    }
    return new Line({
      ...this.state(),
      consumption: MaterialRules.consume(this.consumption, fact),
      unpublishedFacts: Object.freeze([...this.unpublishedFacts, fact]),
    });
  }

  /**
   * Lo que ya corresponde publicar: todo al quedar done o cancelled; antes, solo lo que compensa un
   * consumo ya publicado, aunque la linea se haya reabierto (R5).
   */
  get dueFacts(): readonly MaterialFact[] {
    if (this.status === "done" || this.status === "cancelled") return this.unpublishedFacts;
    const pending = new Set(this.unpublishedFacts.map((fact) => fact.id.value));
    return this.unpublishedFacts.filter(
      ({ reversesFactId }) => reversesFactId !== undefined && !pending.has(reversesFactId),
    );
  }

  /** La linea sin lo que ya corresponde publicar; la orden la usa al publicarlo. */
  published(): Line {
    const due = new Set(this.dueFacts);
    if (due.size === 0) return this;
    const pending = this.unpublishedFacts.filter((fact) => !due.has(fact));
    return new Line({ ...this.state(), unpublishedFacts: Object.freeze(pending) });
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

  /** Rechazo del cliente: cancela desde cualquier estado que R1 permite cancelar (R2). */
  reject(reason: string, at: Date): Line {
    return this.cancel(reason, at);
  }

  /** Sube la revision y devuelve la linea a pending: lo nuevo hay que autorizarlo (R2). */
  changeScope(scope: LineScopeDto, at: Date, { reopened = false } = {}): Line {
    this.requireScopeChange("change the scope of", reopened);
    const { description, quantity, service, materials } = scope;
    if ([description, quantity, service, materials].every((entry) => entry === undefined)) {
      throw LineError.invalidScope();
    }
    // La descripcion se valida antes que la cantidad.
    const nextDescription =
      description === undefined ? this.description : LineRules.requireDescription(description);
    const target = quantity === undefined ? this.quantity : LineRules.requireQuantity(quantity);
    if (target.compare(this.executedQuantity) < 0) throw LineError.targetBelowExecuted();
    return this.rescoped(
      {
        description: nextDescription,
        quantity: target,
        materials:
          materials === undefined ? this.materials : MaterialRules.requirePlanned(materials),
        service:
          service === undefined
            ? this.service
            : service === null
              ? undefined
              : LineRules.requireService(service),
      },
      at,
    );
  }

  /**
   * Las cosas son parte del alcance (R2); repetir las mismas no cambia nada. Lo ya trabajado o
   * consumido no se muda: el trabajo sobre otra cosa es una linea nueva.
   */
  workOn(itemIds: readonly string[], at: Date, { reopened = false, timed = false } = {}): Line {
    this.requireNotCancelled("change the items of");
    const next = parseItemIds(itemIds);
    const current = new Set(this.itemIds.map(({ value }) => value));
    if (next.length === current.size && next.every(({ value }) => current.has(value))) return this;
    this.requireScopeChange("change the items of", reopened);
    this.requireUnworked(timed);
    return this.rescoped({ itemIds: next }, at);
  }

  /**
   * La orden suma una cosa y `had` son las que tenia. Una linea sin cosas abarca toda la orden: lo ya
   * decidido o trabajado queda atado a las de antes, sin revision nueva (R2). Si no habia ninguna no
   * hay a que atarlo: es alcance nuevo, que lo trabajado no admite.
   */
  beforeItemAdded(had: readonly ItemId[], at: Date, timed: boolean): Line {
    if (this.itemIds.length > 0) return this;
    if (had.length === 0) {
      this.requireUnworked(timed);
      // Una linea cancelada es terminal: no hay nada que volver a decidir.
      return this.status === "cancelled" ? this : this.rescoped({}, at);
    }
    const undecided = this.status === "pending" || this.status === "cancelled";
    if (undecided && !this.hasRecordedWork(timed)) return this;
    return new Line({ ...this.state(), itemIds: Object.freeze([...had]) });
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

  /**
   * Tiempo registrado (vive fuera de la linea, por eso llega dado), un paso marcado, o lo ejecutado
   * o consumido neto; lo devuelto por completo ya no cuenta.
   */
  private hasRecordedWork(timed: boolean): boolean {
    return (
      timed ||
      this.steps.some((step) => step.done) ||
      this.executedQuantity.coefficient > 0n ||
      this.consumption.some(({ quantity }) => quantity.coefficient > 0n)
    );
  }

  /** Lo trabajado no pasa a otra cosa: ese trabajo es una linea nueva (R2). */
  private requireUnworked(timed: boolean): void {
    if (this.hasRecordedWork(timed)) {
      throw LineError.invalidTransition(this.status, "move the work or consumption recorded on");
    }
  }

  /** Pasar de done a pending exige una orden reabierta (R1). */
  private requireScopeChange(action: string, reopened: boolean): void {
    if (this.status === "done" && !reopened) {
      throw LineError.requiresReopening();
    }
    this.requireStatus(action, "pending", "authorized", "in_progress", "on_hold", "done");
  }

  /** Alcance nuevo: sube la revision y la linea vuelve a pending, sin espera en curso (R2). */
  private rescoped(changes: Partial<LineState>, at: Date): Line {
    return new Line({
      ...this.state(),
      ...changes,
      status: "pending",
      revision: this.revision + 1,
      reason: undefined,
      heldFrom: undefined,
      holds: this.closeHold(at),
    });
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
