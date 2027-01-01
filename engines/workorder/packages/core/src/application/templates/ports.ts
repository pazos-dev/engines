import type { TemplateContentDto, TemplateId, WorkTemplate } from "../../domain/index.js";

export interface TemplateListCriteria {
  readonly retired?: boolean;
}

/** La posicion es la clave inmutable del cursor, creciente por orden de creacion. */
export interface ListedTemplate {
  readonly position: number;
  readonly template: WorkTemplate;
}

/** Las versiones solo se agregan y una plantilla no se borra (S25). */
export interface TemplateRepository {
  /** false si el id ya existe. */
  insert(template: WorkTemplate): Promise<boolean>;
  /** Agrega la version solo si la vigente es `expectedVersion` y la plantilla no esta retirada. */
  appendVersion(
    id: TemplateId,
    content: TemplateContentDto,
    expectedVersion: number,
  ): Promise<boolean>;
  /** Con las mismas condiciones que appendVersion. */
  retire(
    id: TemplateId,
    retirement: { readonly at: Date; readonly actorId: string },
    expectedVersion: number,
  ): Promise<boolean>;
  findById(id: TemplateId): Promise<WorkTemplate | null>;
  /** Como findById, pero la plantilla no cambia hasta que termine la transaccion. */
  findForUpdate(id: TemplateId): Promise<WorkTemplate | null>;
  /** Hasta `limit` plantillas con posicion mayor que `afterPosition`. */
  list(
    criteria: TemplateListCriteria,
    limit: number,
    afterPosition?: number,
  ): Promise<readonly ListedTemplate[]>;
  count(criteria: TemplateListCriteria): Promise<number>;
}
