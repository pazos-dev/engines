import type { StoredOutboxMessage } from "../../application/index.js";
import type {
  Appointment,
  Authorization,
  Execution,
  Intake,
  MaterialFact,
  Note,
  PreventiveOccurrence,
  PreventivePlan,
  UsageReading,
  TimeEntry,
  WorkOrder,
  WorkTemplate,
} from "../../domain/index.js";
import type { MemoryIdempotencyRecord } from "./memory-idempotency.js";

/** Datos de una empresa. Las entidades son inmutables, asi que copiar los mapas alcanza. */
export interface MemoryCompanyState {
  readonly orders: Map<string, WorkOrder>;
  readonly intakes: Map<string, Intake>;
  readonly notes: Map<string, Note>;
  readonly authorizations: Map<string, Authorization>;
  readonly executions: Map<string, Execution>;
  readonly materialFacts: Map<string, MaterialFact>;
  readonly outbox: Map<string, StoredOutboxMessage>;
  /** Solo el cifrado, por orden y entrada. */
  readonly secrets: Map<string, string>;
  /** El orden de insercion es la posicion del cursor: nunca se borran. */
  readonly templates: Map<string, WorkTemplate>;
  /** Como en templates, la posicion del cursor es el orden de insercion. */
  readonly timeEntries: Map<string, TimeEntry>;
  /** Como en templates, la posicion del cursor es el orden de insercion. */
  readonly appointments: Map<string, Appointment>;
  /** Como en templates, la posicion del cursor es el orden de insercion. */
  readonly preventivePlans: Map<string, PreventivePlan>;
  /** Por plan, la ultima lectura: las anteriores quedan en el historial. */
  readonly preventiveReadings: Map<string, UsageReading>;
  readonly preventiveOccurrences: PreventiveOccurrence[];
  /** Entradas serializadas: nada de lo devuelto puede alterar lo guardado. */
  readonly history: string[];
  readonly idempotency: Map<string, MemoryIdempotencyRecord>;
  lastNumber: number;
}

export function emptyCompanyState(): MemoryCompanyState {
  return {
    orders: new Map(),
    intakes: new Map(),
    notes: new Map(),
    authorizations: new Map(),
    executions: new Map(),
    materialFacts: new Map(),
    outbox: new Map(),
    secrets: new Map(),
    templates: new Map(),
    timeEntries: new Map(),
    appointments: new Map(),
    preventivePlans: new Map(),
    preventiveReadings: new Map(),
    preventiveOccurrences: [],
    history: [],
    idempotency: new Map(),
    lastNumber: 999,
  };
}

export function cloneCompanyState(state: MemoryCompanyState): MemoryCompanyState {
  return {
    orders: new Map(state.orders),
    intakes: new Map(state.intakes),
    notes: new Map(state.notes),
    authorizations: new Map(state.authorizations),
    executions: new Map(state.executions),
    materialFacts: new Map(state.materialFacts),
    outbox: new Map(state.outbox),
    secrets: new Map(state.secrets),
    templates: new Map(state.templates),
    timeEntries: new Map(state.timeEntries),
    appointments: new Map(state.appointments),
    preventivePlans: new Map(state.preventivePlans),
    preventiveReadings: new Map(state.preventiveReadings),
    preventiveOccurrences: [...state.preventiveOccurrences],
    history: [...state.history],
    idempotency: new Map(state.idempotency),
    lastNumber: state.lastNumber,
  };
}
