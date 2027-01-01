import type { Decimal } from "@pazos-dev/money";
import type { MaterialQuantity } from "../materials/dto.js";

/** Referencia opaca a un servicio de Catalog con la foto copiada por el host. */
export interface ServiceRef {
  readonly serviceId: string;
  readonly variantId?: string;
  readonly snapshot: {
    readonly name: string;
    readonly variantName?: string;
    readonly estimatedMinutes?: number;
  };
}

export interface StepDto {
  readonly id: string;
  readonly label: string;
  readonly done?: boolean;
}

export interface LineStep {
  readonly id: string;
  readonly label: string;
  readonly done: boolean;
}

/** Periodo en espera en milisegundos de epoca; sin `to` mientras sigue en espera. */
export interface HoldPeriod {
  readonly from: number;
  readonly to: number | undefined;
}

export interface CreateLineDto {
  readonly id: string;
  readonly description: string;
  readonly quantity: Decimal;
  readonly service?: ServiceRef;
  readonly itemIds?: readonly string[];
  readonly steps?: readonly StepDto[];
  readonly assignees?: readonly string[];
  readonly materials?: readonly MaterialQuantity[];
}

/** Plantilla y version de las que se copio una linea (S25). */
export interface TemplateRef {
  readonly templateId: string;
  readonly version: number;
}

/** Linea copiada de una plantilla; solo la produce la plantilla, nunca la entrada del host. */
export type CopiedLineDto = CreateLineDto & {
  readonly template: TemplateRef;
  readonly estimatedMinutes?: number;
};

/** Cambio de alcance (R2). `service: null` quita la referencia. */
export interface LineScopeDto {
  readonly description?: string;
  readonly quantity?: Decimal;
  readonly service?: ServiceRef | null;
  /** Reemplaza la lista entera; vacia la quita. */
  readonly materials?: readonly MaterialQuantity[];
}
