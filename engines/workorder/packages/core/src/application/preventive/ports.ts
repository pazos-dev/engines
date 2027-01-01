import type {
  PreventiveChangeDto,
  PreventiveOccurrence,
  PreventivePlan,
  PreventivePlanId,
  PreventiveProgress,
  UsageReading,
} from "../../domain/index.js";

export interface PreventivePlanListCriteria {
  readonly active?: boolean;
}

/** La posicion es la clave inmutable del cursor, creciente por orden de creacion. */
export interface ListedPreventivePlan {
  readonly position: number;
  readonly plan: PreventivePlan;
}

export interface ListedPreventiveOccurrence {
  readonly position: number;
  readonly occurrence: PreventiveOccurrence;
}

/** Versiones, lecturas y ocurrencias solo se agregan; un plan no se borra (S28). */
export interface PreventivePlanRepository {
  /** false si el id ya existe. */
  insert(plan: PreventivePlan): Promise<boolean>;
  /** Agrega la version solo si la vigente es `expectedVersion` y el plan sigue activo. */
  appendVersion(
    id: PreventivePlanId,
    change: PreventiveChangeDto,
    expectedVersion: number,
  ): Promise<boolean>;
  /** Con las mismas condiciones que appendVersion. */
  deactivate(
    id: PreventivePlanId,
    stamp: { readonly at: Date; readonly actorId: string },
    expectedVersion: number,
  ): Promise<boolean>;
  findById(id: PreventivePlanId): Promise<PreventivePlan | null>;
  /** Como findById, pero el plan y su avance no cambian hasta que termine la transaccion. */
  findForUpdate(id: PreventivePlanId): Promise<PreventivePlan | null>;
  /** Hasta `limit` planes con posicion mayor que `afterPosition`. */
  list(
    criteria: PreventivePlanListCriteria,
    limit: number,
    afterPosition?: number,
  ): Promise<readonly ListedPreventivePlan[]>;
  count(criteria: PreventivePlanListCriteria): Promise<number>;
  progress(id: PreventivePlanId): Promise<PreventiveProgress>;
  appendReading(id: PreventivePlanId, reading: UsageReading): Promise<void>;
  /** false si el plan ya tiene una orden para ese vencimiento o umbral. */
  insertOccurrence(occurrence: PreventiveOccurrence): Promise<boolean>;
  /** Hasta `limit` ocurrencias del plan con posicion mayor que `afterPosition`. */
  listOccurrences(
    id: PreventivePlanId,
    limit: number,
    afterPosition?: number,
  ): Promise<readonly ListedPreventiveOccurrence[]>;
  countOccurrences(id: PreventivePlanId): Promise<number>;
}
