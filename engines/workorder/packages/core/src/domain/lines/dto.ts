import type { Decimal } from "@pazos-dev/money";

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
}

/** Cambio de alcance (R2). `service: null` quita la referencia. */
export interface LineScopeDto {
  readonly description?: string;
  readonly quantity?: Decimal;
  readonly service?: ServiceRef | null;
}
