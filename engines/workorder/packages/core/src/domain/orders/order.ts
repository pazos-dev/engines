import type { Authorization } from "../authorizations/authorization.js";
import { AuthorizationError } from "../authorizations/errors.js";
import type { IntakeId } from "../intakes/index.js";
import { Item } from "../items/item.js";
import type { CreateItemDto } from "../items/index.js";
import { Line } from "../lines/line.js";
import type { CreateLineDto } from "../lines/index.js";
import type { MaterialFact } from "../materials/material-fact.js";
import { Customer } from "../shared/value-objects/customer.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type { CreateWorkOrderDto, RescheduleDto } from "./dto.js";
import { OrderError } from "./errors.js";
import { ORDER_TYPES, OrderRules } from "./rules.js";
import type { OrderType, TechnicalStatus } from "./rules.js";
import { DeadlineChange } from "./value-objects/deadline-change.js";
import { OrderId } from "./value-objects/order-id.js";
import { OrderNumber } from "./value-objects/order-number.js";

interface OrderState {
  readonly id: OrderId;
  readonly number: OrderNumber;
  readonly type: OrderType;
  readonly customer: Customer | undefined;
  readonly intakeId: IntakeId | undefined;
  readonly description: string | undefined;
  readonly place: string | undefined;
  readonly items: readonly Item[];
  readonly lines: readonly Line[];
  readonly openedAt: Date;
  readonly openedBy: string;
  readonly promisedAt: Date;
  readonly deadlineChanges: readonly DeadlineChange[];
  readonly revision: number;
}

/**
 * Raiz inmutable de la orden de trabajo. Toda mutacion devuelve otra instancia con la revision
 * siguiente, que es la que un comando compara con su expectedRevision (R6).
 */
export class WorkOrder {
  readonly id: OrderId;
  readonly number: OrderNumber;
  readonly type: OrderType;
  readonly customer: Customer | undefined;
  readonly intakeId: IntakeId | undefined;
  readonly description: string | undefined;
  readonly place: string | undefined;
  readonly items: readonly Item[];
  readonly lines: readonly Line[];
  readonly openedBy: string;
  readonly deadlineChanges: readonly DeadlineChange[];
  readonly revision: number;
  readonly #openedAt: Date;
  readonly #promisedAt: Date;

  private constructor(state: OrderState) {
    requireConsistentContent(state);
    if (state.promisedAt < state.openedAt) {
      throw OrderError.promisedBeforeOpening();
    }
    this.id = state.id;
    this.number = state.number;
    this.type = state.type;
    this.customer = state.customer;
    this.intakeId = state.intakeId;
    this.description = state.description;
    this.place = state.place;
    this.items = Object.freeze([...state.items]);
    this.lines = Object.freeze([...state.lines]);
    this.openedBy = state.openedBy;
    this.deadlineChanges = Object.freeze([...state.deadlineChanges]);
    this.revision = state.revision;
    this.#openedAt = state.openedAt;
    this.#promisedAt = state.promisedAt;
    Object.freeze(this);
  }

  static create(dto: CreateWorkOrderDto): WorkOrder {
    const invalidInstant = () => OrderError.invalidInstant();
    const invalidText = () => OrderError.invalidText();
    if (!ORDER_TYPES.includes(dto.type)) {
      throw OrderError.invalidType();
    }
    if ((dto.type === "customer") !== (dto.customer !== undefined)) {
      throw OrderError.invalidCustomer();
    }
    if (!(dto.number instanceof OrderNumber)) {
      throw OrderError.invalidNumber();
    }
    const customer = dto.customer === undefined ? undefined : new Customer(dto.customer);
    if (dto.intake !== undefined && dto.intake.customer.partyId !== customer?.partyId) {
      throw OrderError.intakeMismatch();
    }
    return new WorkOrder({
      id: new OrderId(dto.id),
      number: dto.number,
      type: dto.type,
      customer,
      intakeId: dto.intake?.id,
      description:
        dto.description === undefined
          ? undefined
          : TextRules.requireText(dto.description, invalidText),
      place: dto.place === undefined ? undefined : TextRules.requireText(dto.place, invalidText),
      items: (dto.items ?? []).map((item) => Item.create(item)),
      lines: (dto.lines ?? []).map((line) => bornLine(dto.type, Line.create(line))),
      openedAt: InstantRules.requireInstant(dto.openedAt, invalidInstant),
      openedBy: TextRules.requireText(dto.openedBy, () => OrderError.invalidActor()),
      promisedAt: InstantRules.requireInstant(dto.promisedAt, invalidInstant),
      deadlineChanges: [],
      revision: 1,
    });
  }

  get openedAt(): Date {
    return new Date(this.#openedAt.getTime());
  }

  get promisedAt(): Date {
    return new Date(this.#promisedAt.getTime());
  }

  get technicalStatus(): TechnicalStatus {
    return OrderRules.deriveTechnicalStatus(this.lines.map((line) => line.status));
  }

  /** Tiempo hasta la entrega prometida segun el instante dado; negativo si esta vencida. */
  remainingMs(at: Date): number {
    const now = InstantRules.requireInstant(at, () => OrderError.invalidInstant());
    return this.#promisedAt.getTime() - now.getTime();
  }

  /** Tiempo con alguna linea en espera hasta el instante dado, incluida la espera en curso. */
  waitedMs(at: Date): number {
    const until = InstantRules.requireInstant(at, () => OrderError.invalidInstant()).getTime();
    return OrderRules.waitedOnHoldMs(
      this.lines.flatMap((line) => line.holds),
      until,
    );
  }

  requireRevision(expected: number): void {
    if (expected !== this.revision) {
      throw OrderError.staleRevision(expected, this.revision);
    }
  }

  line(lineId: string): Line {
    const found = this.lines.find((line) => line.id.value === lineId);
    if (found === undefined) {
      throw OrderError.unknownLine();
    }
    return found;
  }

  addItem(dto: CreateItemDto): WorkOrder {
    return this.next({ items: [...this.items, Item.create(dto)] });
  }

  addLine(dto: CreateLineDto): WorkOrder {
    return this.next({ lines: [...this.lines, bornLine(this.type, Line.create(dto))] });
  }

  /** Aplica una operacion de la linea, que conserva sus propias reglas. */
  updateLine(lineId: string, change: (line: Line) => Line): WorkOrder {
    const current = this.line(lineId);
    const updated = change(current);
    if (!(updated instanceof Line) || !updated.id.equals(current.id)) {
      throw OrderError.invalidLine();
    }
    const next = updated.revision === current.revision ? updated : bornLine(this.type, updated);
    return this.next({ lines: this.lines.map((line) => (line === current ? next : line)) });
  }

  /** Aplica una decision del cliente a todas sus lineas, o a ninguna (S22, R2). */
  applyDecision(authorization: Authorization): WorkOrder {
    if (this.type === "internal") throw AuthorizationError.internalOrder();
    if (authorization.source !== "customer") throw AuthorizationError.invalid();
    if (!authorization.orderId.equals(this.id)) throw AuthorizationError.orderMismatch();
    const { decision, reason = "", at } = authorization;
    const decided = new Map<string, Line>();
    for (const { lineId, revision } of authorization.lines) {
      const current = this.line(lineId.value);
      if (current.revision !== revision) {
        throw AuthorizationError.staleLineRevision(revision, current.revision);
      }
      decided.set(
        lineId.value,
        decision === "approved" ? current.authorize() : current.reject(reason, at),
      );
    }
    return this.next({ lines: this.lines.map((line) => decided.get(line.id.value) ?? line) });
  }

  /**
   * Entrega los hechos materiales que ya corresponde publicar, los de lineas done o cancelled, y la
   * orden sin ellos pendientes, con la misma revision: cada hecho sale una sola vez (R5).
   */
  releaseMaterialFacts(): {
    readonly order: WorkOrder;
    readonly facts: readonly MaterialFact[];
  } {
    const due = (line: Line) =>
      (line.status === "done" || line.status === "cancelled") && line.unpublishedFacts.length > 0;
    const facts = this.lines.filter(due).flatMap((line) => line.unpublishedFacts);
    if (facts.length === 0) return { order: this, facts };
    const lines = this.lines.map((line) => (due(line) ? line.published() : line));
    return { order: this.copy({ lines }), facts };
  }

  reschedule(dto: RescheduleDto): WorkOrder {
    const change = new DeadlineChange(
      dto,
      this.promisedAt,
      this.#openedAt,
      this.lines.flatMap((line) => line.holds),
    );
    return this.next({
      promisedAt: change.promisedAt,
      deadlineChanges: [...this.deadlineChanges, change],
    });
  }

  private next(changes: Partial<OrderState>): WorkOrder {
    return this.copy({ ...changes, revision: this.revision + 1 });
  }

  private copy(changes: Partial<OrderState>): WorkOrder {
    return new WorkOrder({
      ...this,
      openedAt: this.#openedAt,
      promisedAt: this.#promisedAt,
      ...changes,
    });
  }
}

/** En una orden interna cada revision nace autorizada (R2). */
function bornLine(type: OrderType, line: Line): Line {
  return type === "internal" && line.status === "pending" ? line.authorize() : line;
}

function requireConsistentContent(state: OrderState): void {
  const itemIds = new Set(state.items.map((item) => item.id.value));
  if (itemIds.size !== state.items.length) {
    throw OrderError.duplicateItem();
  }
  if (itemIds.size === 0 && (state.description === undefined || state.place === undefined)) {
    throw OrderError.withoutItems();
  }
  if (new Set(state.lines.map((line) => line.id.value)).size !== state.lines.length) {
    throw OrderError.duplicateLine();
  }
  if (state.lines.some((line) => line.itemIds.some((id) => !itemIds.has(id.value)))) {
    throw OrderError.unknownItem();
  }
}
