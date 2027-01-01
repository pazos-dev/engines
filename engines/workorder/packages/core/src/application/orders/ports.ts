import type {
  CompanyScope,
  Intake,
  IntakeId,
  OrderId,
  OrderNumber,
  OrderType,
  TechnicalStatus,
  WorkOrder,
} from "../../domain/index.js";
import type { AppointmentRepository } from "../appointments/ports.js";
import type { AuthorizationRepository } from "../authorizations/ports.js";
import type { ExecutionRepository } from "../executions/ports.js";
import type { MaterialFactRepository } from "../materials/ports.js";
import type { SecretRepository } from "../device-access/ports.js";
import type { NoteRepository } from "../notes/ports.js";
import type { PreventivePlanRepository } from "../preventive/ports.js";
import type { TemplateRepository } from "../templates/ports.js";
import type { TimeEntryRepository } from "../time/ports.js";
import type { Clock, IdempotencyStore, IdGenerator, OutboxStore } from "../shared/index.js";

/** Criterios del listado, siempre ordenado por numero ascendente. */
export interface OrderListCriteria {
  readonly type?: OrderType;
  readonly partyId?: string;
  readonly intakeId?: string;
  readonly originalOrderId?: string;
  /** false deja afuera las cerradas, que no tienen plazo (S33). */
  readonly closed?: boolean;
  readonly technicalStatus?: TechnicalStatus;
  readonly promisedBefore?: Date;
  readonly promisedAtOrAfter?: Date;
  readonly promisedAtOrBefore?: Date;
}

export interface OrderRepository {
  /**
   * false si el id ya existe; falla si otra orden de la empresa ya tiene el numero (S29). Como
   * update, falla si una entrada nueva usa como origen una salida que ya entro como cosa, en esta
   * orden o en otra, tambien bajo concurrencia; el reclamo es permanente (S34).
   */
  insert(order: WorkOrder): Promise<boolean>;
  /** Reemplaza solo si la revision guardada es `expectedRevision` (R6); el numero no cambia. */
  update(order: WorkOrder, expectedRevision: number): Promise<boolean>;
  findById(id: OrderId): Promise<WorkOrder | null>;
  /** Como findById, pero la orden no cambia hasta que termine la transaccion. */
  findForUpdate(id: OrderId): Promise<WorkOrder | null>;
  findByNumber(number: OrderNumber): Promise<WorkOrder | null>;
  /** Hasta `limit` ordenes con numero mayor que `afterNumber`. */
  list(
    criteria: OrderListCriteria,
    limit: number,
    afterNumber?: number,
  ): Promise<readonly WorkOrder[]>;
  count(criteria: OrderListCriteria): Promise<number>;
}

export interface IntakeRepository {
  /** false si el id ya existe. */
  insert(intake: Intake): Promise<boolean>;
  findById(id: IntakeId): Promise<Intake | null>;
}

/** Contador de la empresa, bloqueado en la misma transaccion; puede dejar huecos (R6). */
export interface OrderNumberSequence {
  next(): Promise<OrderNumber>;
}

export interface HistorySubject {
  readonly kind: "order" | "intake" | "template" | "preventive_plan";
  readonly id: string;
}

/** Hecho auditado (S23): quien, cuando, que operacion y con que datos. */
export interface HistoryEntry {
  readonly subject: HistorySubject;
  readonly operation: string;
  /** Revision de la orden que dejo el cambio, o version de la plantilla o del plan; 1 en ingresos. */
  readonly revision: number;
  readonly actorId: string;
  readonly at: string;
  readonly details: Readonly<Record<string, unknown>>;
}

/** Solo agrega: no existe actualizar ni borrar. */
export interface HistoryRepository {
  append(entry: HistoryEntry): Promise<void>;
  list(subject: HistorySubject): Promise<readonly HistoryEntry[]>;
}

/** Lo que una unidad de trabajo expone ya acotado por empresa y transaccion. */
export interface WorkOrderTransaction {
  readonly orders: OrderRepository;
  readonly intakes: IntakeRepository;
  readonly notes: NoteRepository;
  readonly authorizations: AuthorizationRepository;
  readonly executions: ExecutionRepository;
  readonly materialFacts: MaterialFactRepository;
  readonly outbox: OutboxStore;
  readonly secrets: SecretRepository;
  readonly templates: TemplateRepository;
  readonly timeEntries: TimeEntryRepository;
  readonly appointments: AppointmentRepository;
  readonly preventivePlans: PreventivePlanRepository;
  readonly numbers: OrderNumberSequence;
  readonly history: HistoryRepository;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
}

/** Estado, historial, outbox y clave idempotente quedan en una sola transaccion o no queda ninguno. */
export interface WorkOrderUnitOfWork {
  run<T>(scope: CompanyScope, work: (tx: WorkOrderTransaction) => Promise<T>): Promise<T>;
  runRead<T>(scope: CompanyScope, work: (tx: WorkOrderTransaction) => Promise<T>): Promise<T>;
}
