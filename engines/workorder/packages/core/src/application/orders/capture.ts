/**
 * Captura de la entrada de cada comando antes de cualquier espera: lee por acceso a propiedad, una
 * sola vez, solo los campos soportados, para que huella, historial y efecto vean los mismos valores.
 */
import type {
  CreateItemDto,
  CreateLineDto,
  CreateOutputDto,
  CustomerDto,
  ItemIdentifier,
  LineScopeDto,
  MaterialQuantity,
  OutputRef,
  ThingRef,
  ServiceRef,
  StepDto,
} from "../../domain/index.js";
import type {
  AddItemInput,
  AddLineInput,
  AssignLineInput,
  ChangeLineScopeInput,
  CheckLineStepInput,
  LineInput,
  LineReasonInput,
  OpenIntakeInput,
  OpenOrderInput,
  OrderChangeInput,
  ApplyTemplateInput,
  TemplateApplication,
  RescheduleInput,
  SetLineItemsInput,
  SetLineStepsInput,
} from "./dto.js";
import type {
  CreateTemplateInput,
  RetireTemplateInput,
  ReviseTemplateInput,
  TemplateContentInput,
} from "../templates/dto.js";
import type { TemplateLineDto, TemplateStep } from "../../domain/index.js";
import type { AuthorizeLinesInput, RejectLinesInput } from "../authorizations/dto.js";
import type { AddNoteInput, CorrectNoteInput } from "../notes/dto.js";
import type { RecordExecutionInput } from "../executions/dto.js";
import type { RecordMaterialFactInput } from "../materials/dto.js";
import type {
  AddOutputInput,
  ChangePlannedDestinationInput,
  RecordDestinationInput,
} from "../outputs/dto.js";
import type {
  CloseOrderInput,
  RecordHandoverInput,
  RecordReentryInput,
  ReopenOrderInput,
} from "../closing/dto.js";
import type { ReadSecretInput, RemoveSecretInput, SetSecretInput } from "../device-access/dto.js";

/** Obliga a nombrar todos los campos del DTO. */
type Fields<T> = { readonly [K in keyof Required<T>]: T[K & keyof T] | undefined };

/** Lo que no es objeto pasa tal cual para que lo rechace el dominio; los ausentes no se copian. */
export function object<T>(value: T, read: (source: T) => Fields<T>): T {
  if (typeof value !== "object" || value === null) return value;
  const present = Object.entries(read(value)).filter(([, field]) => field !== undefined);
  return Object.fromEntries(present) as T;
}

export function list<E>(
  value: readonly E[] | undefined,
  each: (entry: E) => E = (entry) => entry,
): readonly E[] | undefined {
  return Array.isArray(value) ? value.map(each) : value;
}

/** Los mapas de atributos libres se copian enteros: sus claves no se conocen de antemano. */
export function record<T>(value: T): T {
  return typeof value === "object" && value !== null ? { ...value } : value;
}

export function date(value: Date): Date {
  return value instanceof Date ? new Date(value.getTime()) : value;
}

export const customer = (value: CustomerDto) =>
  object(value, (c) => ({
    partyId: c.partyId,
    snapshot: object(c.snapshot, (s) => ({ name: s.name, attributes: record(s.attributes) })),
  }));

export const identifier = (value: ItemIdentifier) =>
  object(value, (i) => ({ type: i.type, value: i.value }));

const origin = (value: OutputRef | undefined) =>
  value === undefined
    ? undefined
    : object(value, (o) => ({ orderId: o.orderId, outputId: o.outputId }));

const thingRef = (value: ThingRef) => object(value, (t) => ({ kind: t.kind, id: t.id }));

const output = (value: CreateOutputDto) =>
  object(value, (o) => ({
    id: o.id,
    kind: o.kind,
    label: o.label,
    description: o.description,
    identifiers: list(o.identifiers, identifier),
    attributes: record(o.attributes),
    itemIds: list(o.itemIds),
    replacesItem: o.replacesItem,
    plannedDestination: o.plannedDestination,
  }));

const item = (value: CreateItemDto) =>
  object(value, (i) => ({
    id: i.id,
    kind: i.kind,
    label: i.label,
    identifiers: list(i.identifiers, identifier),
    attributes: record(i.attributes),
    origin: origin(i.origin),
    plannedDestination: i.plannedDestination,
  }));

const service = <T extends ServiceRef | null | undefined>(value: T) =>
  object<ServiceRef>(value as ServiceRef, (s) => ({
    serviceId: s.serviceId,
    variantId: s.variantId,
    snapshot: object(s.snapshot, (snapshot) => ({
      name: snapshot.name,
      variantName: snapshot.variantName,
      estimatedMinutes: snapshot.estimatedMinutes,
    })),
  })) as T;

const step = (value: StepDto) => object(value, (s) => ({ id: s.id, label: s.label, done: s.done }));

const material = (value: MaterialQuantity) =>
  object(value, (m) => ({ materialRef: m.materialRef, quantity: m.quantity, unit: m.unit }));

const line = (value: CreateLineDto) =>
  object(value, (l) => ({
    id: l.id,
    description: l.description,
    quantity: l.quantity,
    service: service(l.service),
    itemIds: list(l.itemIds),
    steps: list(l.steps, step),
    materials: list(l.materials, material),
    assignees: list(l.assignees),
  }));

const lineScope = (value: LineScopeDto) =>
  object(value, (s) => ({
    description: s.description,
    quantity: s.quantity,
    service: service(s.service),
    materials: list(s.materials, material),
  }));

const application = (value: TemplateApplication) =>
  object(value, (a) => ({
    templateId: a.templateId,
    version: a.version,
    lineIds: list(a.lineIds),
  }));

/** El paso de plantilla no tiene `done`. */
const templateStep = (value: TemplateStep) => object(value, (s) => ({ id: s.id, label: s.label }));

const templateLine = (value: TemplateLineDto) =>
  object(value, (l) => ({
    description: l.description,
    quantity: l.quantity,
    service: service(l.service),
    steps: list(l.steps, templateStep),
    materials: list(l.materials, material),
    estimatedMinutes: l.estimatedMinutes,
  }));

const templateContent = (input: TemplateContentInput) => ({
  name: input.name,
  lines: list(input.lines, templateLine),
});

const change = (input: OrderChangeInput) => ({
  idempotencyKey: input.idempotencyKey,
  orderId: input.orderId,
  expectedRevision: input.expectedRevision,
});

const lineChange = (input: LineInput) => ({ ...change(input), lineId: input.lineId });

const decision = (input: AuthorizeLinesInput) => ({
  ...change(input),
  decidedBy: input.decidedBy,
  channel: input.channel,
  lines: list(input.lines, (entry) =>
    object(entry, (e) => ({ lineId: e.lineId, revision: e.revision })),
  ),
  quoteRef: input.quoteRef,
});

export const capture = {
  recordExecution: (input: RecordExecutionInput) =>
    object(input, (i) => ({
      ...lineChange(i),
      executionId: i.executionId,
      quantity: i.quantity,
      effectiveAt: date(i.effectiveAt),
    })),
  recordMaterialFact: (input: RecordMaterialFactInput) =>
    object(input, (i) => ({
      ...lineChange(i),
      factId: i.factId,
      kind: i.kind,
      materialRef: i.materialRef,
      quantity: i.quantity,
      unit: i.unit,
      reversesFactId: i.reversesFactId,
      origin: origin(i.origin),
    })),
  authorizeLines: (input: AuthorizeLinesInput) => object(input, decision),
  rejectLines: (input: RejectLinesInput) =>
    object(input, (i) => ({ ...decision(i), reason: i.reason })),
  addNote: (input: AddNoteInput) =>
    object(input, (i) => ({
      idempotencyKey: i.idempotencyKey,
      orderId: i.orderId,
      kind: i.kind,
      text: i.text,
      attachmentIds: list(i.attachmentIds),
      lineId: i.lineId,
      itemId: i.itemId,
    })),
  correctNote: (input: CorrectNoteInput) =>
    object(input, (i) => ({
      idempotencyKey: i.idempotencyKey,
      orderId: i.orderId,
      noteId: i.noteId,
      expectedVersion: i.expectedVersion,
      text: i.text,
      attachmentIds: list(i.attachmentIds),
    })),
  addOutput: (input: AddOutputInput) =>
    object(input, (i) => ({ ...change(i), output: output(i.output) })),
  changePlannedDestination: (input: ChangePlannedDestinationInput) =>
    object(input, (i) => ({
      ...change(i),
      target: thingRef(i.target),
      destination: i.destination,
      reason: i.reason,
    })),
  recordDestination: (input: RecordDestinationInput) =>
    object(input, (i) => ({
      ...change(i),
      target: thingRef(i.target),
      destination: i.destination,
      reason: i.reason,
    })),
  closeOrder: (input: CloseOrderInput) =>
    object(input, (i) => ({ ...change(i), reason: i.reason })),
  recordHandover: (input: RecordHandoverInput) =>
    object(input, (i) => ({
      ...change(i),
      things: list(i.things, thingRef),
      receivedBy: i.receivedBy,
    })),
  recordReentry: (input: RecordReentryInput) =>
    object(input, (i) => ({
      ...change(i),
      things: list(i.things, thingRef),
      broughtBy: i.broughtBy,
    })),
  reopenOrder: (input: ReopenOrderInput) =>
    object(input, (i) => ({ ...change(i), reason: i.reason })),
  setSecret: (input: SetSecretInput) =>
    object(input, (i) => ({ ...change(i), itemId: i.itemId, secret: i.secret })),
  removeSecret: (input: RemoveSecretInput) =>
    object(input, (i) => ({ ...change(i), itemId: i.itemId })),
  readSecret: (input: ReadSecretInput) =>
    object(input, (i) => ({ orderId: i.orderId, itemId: i.itemId })),
  openIntake: (input: OpenIntakeInput) =>
    object(input, (i) => ({
      idempotencyKey: i.idempotencyKey,
      customer: customer(i.customer),
    })),
  openOrder: (input: OpenOrderInput) =>
    object(input, (i) => {
      const { customer: party } = i;
      return {
        idempotencyKey: i.idempotencyKey,
        type: i.type,
        customer: party === undefined ? undefined : customer(party),
        intakeId: i.intakeId,
        originalOrderId: i.originalOrderId,
        description: i.description,
        place: i.place,
        items: list(i.items, item),
        lines: list(i.lines, line),
        outputs: list(i.outputs, output),
        promisedAt: date(i.promisedAt),
        template: i.template === undefined ? undefined : application(i.template),
      };
    }),
  createTemplate: (input: CreateTemplateInput) =>
    object(input, (i) => ({ idempotencyKey: i.idempotencyKey, ...templateContent(i) })),
  reviseTemplate: (input: ReviseTemplateInput) =>
    object(input, (i) => ({
      idempotencyKey: i.idempotencyKey,
      templateId: i.templateId,
      expectedVersion: i.expectedVersion,
      ...templateContent(i),
    })),
  retireTemplate: (input: RetireTemplateInput) =>
    object(input, (i) => ({
      idempotencyKey: i.idempotencyKey,
      templateId: i.templateId,
      expectedVersion: i.expectedVersion,
    })),
  applyTemplate: (input: ApplyTemplateInput) =>
    object(input, (i) => ({
      ...change(i),
      templateId: i.templateId,
      version: i.version,
      lineIds: list(i.lineIds),
    })),
  addItem: (input: AddItemInput) => object(input, (i) => ({ ...change(i), item: item(i.item) })),
  addLine: (input: AddLineInput) => object(input, (i) => ({ ...change(i), line: line(i.line) })),
  reschedule: (input: RescheduleInput) =>
    object(input, (i) => ({ ...change(i), promisedAt: date(i.promisedAt), reason: i.reason })),
  line: (input: LineInput) => object(input, lineChange),
  lineReason: (input: LineReasonInput) =>
    object(input, (i) => ({ ...lineChange(i), reason: i.reason })),
  changeLineScope: (input: ChangeLineScopeInput) =>
    object(input, (i) => ({ ...lineChange(i), scope: lineScope(i.scope) })),
  setLineItems: (input: SetLineItemsInput) =>
    object(input, (i) => ({ ...lineChange(i), itemIds: list(i.itemIds) })),
  assignLine: (input: AssignLineInput) =>
    object(input, (i) => ({ ...lineChange(i), assignees: list(i.assignees) })),
  setLineSteps: (input: SetLineStepsInput) =>
    object(input, (i) => ({ ...lineChange(i), steps: list(i.steps, step) })),
  checkLineStep: (input: CheckLineStepInput) =>
    object(input, (i) => ({ ...lineChange(i), stepId: i.stepId, done: i.done })),
};
