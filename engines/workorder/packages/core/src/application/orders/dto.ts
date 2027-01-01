import type {
  CreateItemDto,
  CreateLineDto,
  CreateWorkOrderDto,
  CustomerDto,
  Destination,
  ItemIdentifier,
  OutputRef,
  ThingRef,
  LineScopeDto,
  LineStatus,
  LineStep,
  OrderType,
  ServiceRef,
  StepDto,
  TechnicalStatus,
  TemplateRef,
} from "../../domain/index.js";

export interface OpenIntakeInput {
  readonly idempotencyKey: string;
  readonly customer: CustomerDto;
}

export type OpenOrderInput = Pick<
  CreateWorkOrderDto,
  "type" | "customer" | "description" | "place" | "items" | "lines" | "outputs" | "promisedAt"
> & {
  /** Plantilla cuyas lineas copia la orden al abrirse. */
  readonly template?: TemplateApplication;
  readonly idempotencyKey: string;
  readonly intakeId?: string;
  /** Orden cerrada de la que esta es retrabajo. */
  readonly originalOrderId?: string;
};

/** Que plantilla copiar; sin `version` usa la vigente y sin `lineIds` los genera el motor. */
export interface TemplateApplication {
  readonly templateId: string;
  readonly version?: number;
  readonly lineIds?: readonly string[];
}

export interface OrderChangeInput {
  readonly idempotencyKey: string;
  readonly orderId: string;
  readonly expectedRevision: number;
}

export type AddItemInput = OrderChangeInput & { readonly item: CreateItemDto };
export type AddLineInput = OrderChangeInput & { readonly line: CreateLineDto };
export type ApplyTemplateInput = OrderChangeInput & TemplateApplication;
export type RescheduleInput = OrderChangeInput & {
  readonly promisedAt: Date;
  readonly reason: string;
};
export type LineInput = OrderChangeInput & { readonly lineId: string };
export type LineReasonInput = LineInput & { readonly reason: string };
export type ChangeLineScopeInput = LineInput & { readonly scope: LineScopeDto };
export type SetLineItemsInput = LineInput & { readonly itemIds: readonly string[] };
export type AssignLineInput = LineInput & { readonly assignees: readonly string[] };
export type SetLineStepsInput = LineInput & { readonly steps: readonly StepDto[] };
export type CheckLineStepInput = LineInput & { readonly stepId: string; readonly done: boolean };

export interface CustomerViewDto {
  readonly partyId: string;
  readonly snapshot: {
    readonly name: string;
    readonly attributes: Readonly<Record<string, string>>;
  };
}

export interface IntakeDto {
  readonly id: string;
  readonly customer: CustomerViewDto;
  readonly receivedAt: string;
  readonly receivedBy: string;
}

export interface ItemDto {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly identifiers: readonly ItemIdentifier[];
  readonly attributes: Readonly<Record<string, string>>;
  readonly origin?: OutputRef;
  readonly plannedDestination: Destination;
  readonly destination?: DestinationDto;
}

export interface DestinationDto {
  readonly kind: Destination;
  readonly reason?: string;
  readonly at: string;
  readonly actorId: string;
}

export interface OutputDto {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly description: string;
  readonly identifiers: readonly ItemIdentifier[];
  readonly attributes: Readonly<Record<string, string>>;
  readonly itemIds: readonly string[];
  readonly replacesItem: boolean;
  readonly plannedDestination: Destination;
  readonly destination?: DestinationDto;
}

export interface ClosureDto {
  readonly at: string;
  readonly actorId: string;
  readonly reason?: string;
  readonly reopened?: { readonly at: string; readonly actorId: string; readonly reason: string };
}

export interface HandoverRecordDto {
  readonly id: string;
  readonly things: readonly ThingRef[];
  readonly receivedBy: string;
  readonly handedOverBy: string;
  readonly at: string;
  readonly closure: number;
}

export interface ReentryRecordDto {
  readonly id: string;
  readonly things: readonly ThingRef[];
  readonly broughtBy: string;
  readonly receivedBy: string;
  readonly at: string;
  readonly afterHandovers: number;
}

export interface PlannedMaterialDto {
  readonly materialRef: string;
  readonly quantity: string;
  readonly unit: string;
}

export interface LineDto {
  readonly id: string;
  readonly description: string;
  readonly quantity: string;
  /** Suma de las ejecuciones registradas. */
  readonly executedQuantity: string;
  readonly materials: readonly PlannedMaterialDto[];
  readonly service?: ServiceRef;
  readonly itemIds: readonly string[];
  readonly steps: readonly LineStep[];
  readonly assignees: readonly string[];
  readonly status: LineStatus;
  readonly revision: number;
  readonly reason?: string;
  readonly heldSince?: string;
  readonly template?: TemplateRef;
  readonly estimatedMinutes?: number;
}

export interface DeadlineChangeDto {
  readonly previousPromisedAt: string;
  readonly promisedAt: string;
  readonly at: string;
  readonly reason: string;
  readonly actorId: string;
  readonly waitedMs: number;
}

export interface OrderDto {
  readonly id: string;
  readonly number: number;
  readonly displayNumber: string;
  readonly type: OrderType;
  readonly customer?: CustomerViewDto;
  readonly intakeId?: string;
  readonly originalOrderId?: string;
  readonly description?: string;
  readonly place?: string;
  readonly items: readonly ItemDto[];
  readonly lines: readonly LineDto[];
  readonly outputs: readonly OutputDto[];
  readonly closed: boolean;
  readonly closures: readonly ClosureDto[];
  readonly handovers: readonly HandoverRecordDto[];
  readonly reentries: readonly ReentryRecordDto[];
  readonly openedAt: string;
  readonly openedBy: string;
  readonly promisedAt: string;
  readonly deadlineChanges: readonly DeadlineChangeDto[];
  readonly revision: number;
  readonly technicalStatus: TechnicalStatus;
}

/** Lectura de una orden con su plazo calculado contra el reloj (S33). */
export interface OrderViewDto extends OrderDto {
  /** Milisegundos hasta la entrega prometida; negativo si esta vencida. Ausente si esta cerrada. */
  readonly remainingMs?: number;
  readonly overdue: boolean;
}

export interface OrderListFilter {
  readonly type?: OrderType;
  readonly partyId?: string;
  readonly intakeId?: string;
  /** Retrabajos de esa orden. */
  readonly originalOrderId?: string;
  readonly technicalStatus?: TechnicalStatus;
  readonly overdue?: boolean;
  /** Solo ordenes a las que les queda como maximo este tiempo, vencidas incluidas. */
  readonly maxRemainingMs?: number;
}

export interface WaitedTimeDto {
  readonly orderId: string;
  readonly waitedMs: number;
}

export interface OpenIntakeResult {
  readonly status: "applied" | "replayed";
  readonly intake: IntakeDto;
}

export interface OrderChangeResult {
  readonly status: "applied" | "replayed";
  readonly order: OrderDto;
}
