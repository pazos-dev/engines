import type { OrderId, TimeEntry, TimeEntryId } from "../../domain/index.js";

export interface TimeListCriteria {
  readonly orderId?: string;
  readonly lineId?: string;
  readonly technicianId?: string;
  /** true: corriendo o en pausa; false: cortadas. */
  readonly open?: boolean;
}

/** La posicion es la clave inmutable del cursor, creciente por orden de creacion. */
export interface ListedTimeEntry {
  readonly position: number;
  readonly entry: TimeEntry;
}

/** Una carga no se borra y sus correcciones solo se agregan (R8). */
export interface TimeEntryRepository {
  /** false si el id ya existe. */
  insert(entry: TimeEntry): Promise<boolean>;
  /** Guarda solo si la version vigente es `expectedVersion`. */
  update(entry: TimeEntry, expectedVersion: number): Promise<boolean>;
  findById(id: TimeEntryId): Promise<TimeEntry | null>;
  /** Todas las de una orden, en orden de creacion. */
  listByOrder(orderId: OrderId): Promise<readonly TimeEntry[]>;
  /** Hasta `limit` cargas con posicion mayor que `afterPosition`. */
  list(
    criteria: TimeListCriteria,
    limit: number,
    afterPosition?: number,
  ): Promise<readonly ListedTimeEntry[]>;
  count(criteria: TimeListCriteria): Promise<number>;
  /** Suma de lo que cuenta cada carga, con lo que corre hasta `at`. */
  sumMs(criteria: TimeListCriteria, at: Date): Promise<number>;
}
