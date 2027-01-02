import type { Authorization } from "../authorizations/authorization.js";
import type { IntakeId } from "../intakes/index.js";
import { Item } from "../items/item.js";
import type { CreateItemDto } from "../items/index.js";
import { Line } from "../lines/line.js";
import { LineError } from "../lines/errors.js";
import type { CopiedLineDto, CreateLineDto } from "../lines/index.js";
import type { MaterialFact } from "../materials/material-fact.js";
import { MaterialRules } from "../materials/rules.js";
import type { CreateOutputDto } from "../outputs/dto.js";
import type { Output } from "../outputs/output.js";
import { DestinationRules } from "../outputs/rules.js";
import { Customer } from "../shared/value-objects/customer.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type {
  CloseOrderDto,
  CreateWorkOrderDto,
  HandoverDto,
  PlanDestinationDto,
  ReentryDto,
  RecordDestinationDto,
  ReopenDto,
  RescheduleDto,
} from "./dto.js";
import {
  bornLine,
  bornLines,
  bornOutputs,
  requireConsistentContent,
  requireExternalItem,
  decidedLines,
  linesBeforeItemAdded,
  originalIdOf,
} from "./content.js";
import {
  outThingKeys,
  reentryOf,
  requireDestinationInShop,
  requireInShop,
  startsWork,
  thingKey,
} from "./custody.js";
import { OrderError } from "./errors.js";
import type { StoredOrderDto } from "./rehydration-dto.js";
import { restoredOrderState } from "./rehydration.js";
import { closureOf, destinationRecord, handoverOf, reopenedClosure } from "./lifecycle.js";
import { ORDER_TYPES, OrderRules } from "./rules.js";
import type { OrderType, TechnicalStatus } from "./rules.js";
import type { OrderState } from "./state.js";
import {
  departedItemIds,
  findThing,
  replaceThing,
  requireAllowedDestination,
  requireDisposedThings,
} from "./things.js";
import { requireNotStocked } from "./units.js";
import type { Closure, Handover, Reentry, ThingRef } from "./value-objects/closure.js";
import { DeadlineChange } from "./value-objects/deadline-change.js";
import { OrderId } from "./value-objects/order-id.js";
import { OrderNumber } from "./value-objects/order-number.js";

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
  readonly originalOrderId: OrderId | undefined;
  readonly description: string | undefined;
  readonly place: string | undefined;
  readonly items: readonly Item[];
  readonly lines: readonly Line[];
  readonly outputs: readonly Output[];
  readonly closures: readonly Closure[];
  readonly handovers: readonly Handover[];
  readonly reentries: readonly Reentry[];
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
    this.originalOrderId = state.originalOrderId;
    this.description = state.description;
    this.place = state.place;
    this.items = Object.freeze([...state.items]);
    this.lines = Object.freeze([...state.lines]);
    this.outputs = Object.freeze([...state.outputs]);
    this.closures = Object.freeze([...state.closures]);
    this.handovers = Object.freeze([...state.handovers]);
    this.reentries = Object.freeze([...state.reentries]);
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
    const created = new WorkOrder({
      id: new OrderId(dto.id),
      number: dto.number,
      type: dto.type,
      customer,
      intakeId: dto.intake?.id,
      originalOrderId: originalIdOf(dto.original, customer),
      description:
        dto.description === undefined
          ? undefined
          : TextRules.requireText(dto.description, invalidText),
      place: dto.place === undefined ? undefined : TextRules.requireText(dto.place, invalidText),
      // El spread convierte los huecos en undefined, que map saltearia.
      items: [...(dto.items ?? [])].map((item) => Item.create(item)),
      lines: bornLines(dto.type, dto.lines, dto.copiedLines),
      openedAt: InstantRules.requireInstant(dto.openedAt, invalidInstant),
      openedBy: TextRules.requireText(dto.openedBy, () => OrderError.invalidActor()),
      promisedAt: InstantRules.requireInstant(dto.promisedAt, invalidInstant),
      outputs: bornOutputs(dto.type, dto.outputs),
      closures: [],
      handovers: [],
      reentries: [],
      deadlineChanges: [],
      revision: 1,
    });
    created.items.forEach((item) => requireExternalItem(created, item));
    return created;
  }

  /** Reconstruccion validada desde el estado guardado; solo la usan los adaptadores. */
  static rehydrate(stored: StoredOrderDto): WorkOrder {
    return new WorkOrder(restoredOrderState(stored));
  }

  get closed(): boolean {
    const last = this.closures.at(-1);
    return last !== undefined && last.reopened === undefined;
  }

  get reopened(): boolean {
    return this.closures.length > 0 && !this.closed;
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

  /** Tiempo hasta la entrega prometida, negativo si esta vencida; cerrada ya no tiene plazo (S33). */
  remainingMs(at: Date): number | undefined {
    return OrderRules.remainingMs(this.#promisedAt, at, this.closed);
  }

  /** Tiempo con alguna linea en espera hasta el instante dado, incluida la espera en curso. */
  waitedMs(at: Date): number {
    return OrderRules.waitedMs(this.lines, at);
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

  requireItem(itemId: string): void {
    findThing(this, { kind: "item", id: itemId });
  }

  /** La clave de una entrada no vive en el agregado (R7); guardarla si cambia una orden abierta. */
  secretStored(itemId: string): WorkOrder {
    this.requireItem(itemId);
    this.requireOpen();
    if (outThingKeys(this).has(thingKey({ kind: "item", id: itemId }))) throw OrderError.thingOut();
    return this.next({});
  }

  /** Quitarla se admite tambien cerrada. */
  secretRemoved(itemId: string): WorkOrder {
    this.requireItem(itemId);
    return this.record({});
  }

  /**
   * Entradas que ya salieron del taller: con la orden cerrada, las que no vuelven al cliente y las
   * entregadas en este cierre, ellas mismas o en una salida que las tiene de origen.
   */
  departedItemIds(): readonly string[] {
    return this.closed ? departedItemIds(this, this.handovers, this.closures.length) : [];
  }

  /** Falla si la linea trabaja sobre algo entregado que no reingreso (S35). */
  requireInShop(lineId: string): void {
    requireInShop(this, this.line(lineId));
  }

  addItem(dto: CreateItemDto, at: Date, timedLineIds: ReadonlySet<string>): WorkOrder {
    const item = Item.create(dto);
    requireExternalItem(this, item);
    // Cerrada se informa como tal, antes que cualquier rechazo de una linea.
    this.requireOpen();
    const lines = linesBeforeItemAdded(this, at, timedLineIds);
    return this.next({ items: [...this.items, item], lines });
  }

  addLine(dto: CreateLineDto): WorkOrder {
    return this.next({ lines: [...this.lines, bornLine(this.type, Line.create(dto))] });
  }

  /** Todas las lineas de una plantilla entran en un solo cambio (S25). */
  addCopiedLines(dtos: readonly CopiedLineDto[]): WorkOrder {
    return this.next({ lines: [...this.lines, ...bornLines(this.type, [], dtos)] });
  }

  addOutput(dto: CreateOutputDto): WorkOrder {
    const born = bornOutputs(this.type, [dto]);
    const replaced = born.flatMap((output) => (output.replacesItem ? output.itemIds : []));
    for (const item of this.items.filter((entry) => replaced.some((id) => id.equals(entry.id)))) {
      requireNotStocked(this, item);
    }
    return this.next({ outputs: [...this.outputs, ...born] });
  }

  /** El destino previsto solo cambia con un motivo, que queda en el historial (S20). */
  changePlannedDestination({ target, destination, reason }: PlanDestinationDto): WorkOrder {
    this.requireOpen();
    TextRules.requireText(reason, () => OrderError.reasonRequired("a new plan needs a reason"));
    const kind = requireAllowedDestination(this.type, DestinationRules.require(destination));
    return this.changeThing(target, (thing) => thing.withPlannedDestination(kind));
  }

  /** Registra el destino real; se puede corregir mientras la orden siga abierta (R3). */
  recordDestination(dto: RecordDestinationDto): WorkOrder {
    this.requireOpen();
    const record = destinationRecord(this.type, this.lines, this, dto);
    requireDestinationInShop(this, dto.target, record.kind);
    return this.changeThing(dto.target, (thing) => thing.withDestination(record));
  }

  /**
   * Cierre como hecho guardado (R1). Lo que va a stock queda marcado, y las salidas, ademas,
   * publicadas. Los turnos viven fuera del agregado: los futuros los cancela el comando de cierre.
   */
  close(dto: CloseOrderDto): WorkOrder {
    this.requireOpen();
    const closure = closureOf(dto, this.lines.length, this.technicalStatus);
    requireDisposedThings(this.lines, this);
    const outputs = this.outputs.map((output) =>
      output.destination?.kind === "to_stock" ? output.markStocked() : output,
    );
    const items = this.items.map((item) =>
      item.destination?.kind === "to_stock" ? item.markStocked() : item,
    );
    return this.next({ closures: [...this.closures, closure], items, outputs });
  }

  /** Entrega parcial por cosa de una orden de cliente cerrada; no sabe de pagos (S30). */
  handOver(dto: HandoverDto): WorkOrder {
    if (this.type !== "customer") throw OrderError.handoverNotAllowed();
    if (!this.closed) throw OrderError.notClosed();
    const out = outThingKeys(this);
    const handover = handoverOf(dto, this, this.handovers, this.closures.length, out);
    return this.record({ handovers: [...this.handovers, handover] });
  }

  /** Lo entregado volvio al taller, con la orden abierta o cerrada (S35). */
  recordReentry(dto: ReentryDto): WorkOrder {
    const at = InstantRules.requireInstant(dto.at, () => OrderError.invalidInstant()).getTime();
    return this.record({ reentries: [...this.reentries, reentryOf({ ...dto, at }, this)] });
  }

  /** La garantia y el permiso los controla el host; aca solo motivo y autor (S31). */
  reopen(dto: ReopenDto): WorkOrder {
    const last = this.closures.at(-1);
    if (last === undefined || !this.closed) throw OrderError.notClosed();
    const closures = [...this.closures.slice(0, -1), reopenedClosure(last, dto)];
    return this.record({ closures });
  }

  /** Un consumo o su correccion puede llegar con la orden ya cerrada (R5). */
  recordMaterial(lineId: string, fact: MaterialFact): WorkOrder {
    const current = this.line(lineId);
    // Cerrada solo llega lo que ya paso; una devolucion compensa un consumo (R5, S35).
    if (!this.closed && !MaterialRules.isReversal(fact.kind)) requireInShop(this, current);
    const updated = current.recordMaterial(fact);
    return this.record({ lines: this.lines.map((line) => (line === current ? updated : line)) });
  }

  /** Aplica una operacion de la linea, que conserva sus propias reglas. */
  updateLine(lineId: string, change: (line: Line) => Line): WorkOrder {
    this.requireOpen();
    const current = this.line(lineId);
    const updated = change(current);
    if (!(updated instanceof Line) || !updated.id.equals(current.id)) {
      throw OrderError.invalidLine();
    }
    if (current.status === "done" && updated.status === "pending" && !this.reopened) {
      throw LineError.requiresReopening();
    }
    if (startsWork(current, updated)) requireInShop(this, updated);
    const next = updated.revision === current.revision ? updated : bornLine(this.type, updated);
    return this.next({ lines: this.lines.map((line) => (line === current ? next : line)) });
  }

  /** Aplica una decision del cliente a todas sus lineas, o a ninguna (S22, R2). */
  applyDecision(authorization: Authorization): WorkOrder {
    const decided = decidedLines(this, authorization);
    return this.next({ lines: this.lines.map((line) => decided.get(line.id.value) ?? line) });
  }

  /**
   * Entrega los hechos materiales que ya corresponde publicar y la orden sin ellos pendientes, con
   * la misma revision: cada hecho sale una sola vez (R5).
   */
  releaseMaterialFacts(): {
    readonly order: WorkOrder;
    readonly facts: readonly MaterialFact[];
  } {
    const facts = this.lines.flatMap((line) => line.dueFacts);
    if (facts.length === 0) return { order: this, facts };
    const lines = this.lines.map((line) => line.published());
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

  private requireOpen(): void {
    if (this.closed) throw OrderError.closed();
  }

  private changeThing(
    target: ThingRef,
    change: (thing: Item | Output) => Item | Output,
  ): WorkOrder {
    const current = findThing(this, target);
    requireNotStocked(this, current);
    return this.next(replaceThing(this, current, change(current)));
  }

  /** Cambio de trabajo: una orden cerrada no lo acepta. */
  private next(changes: Partial<OrderState>): WorkOrder {
    this.requireOpen();
    return this.record(changes);
  }

  /** Hecho que se registra aun cerrada: cierre aparte, entrega, reapertura y consumos. */
  private record(changes: Partial<OrderState>): WorkOrder {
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
