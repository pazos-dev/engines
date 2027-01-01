/** Captura de la entrada de los comandos de preventivo, como la de las ordenes. */
import type { PreventiveContentDto } from "../../domain/index.js";
import { customer, identifier, list, object, record } from "../orders/capture.js";
import type {
  CreatePreventivePlanInput,
  DeactivatePreventivePlanInput,
  GenerateDueInput,
  RecordReadingInput,
  RevisePreventivePlanInput,
} from "./dto.js";

function content(input: PreventiveContentDto) {
  const { customer: party, subject, calendar, usage, template } = input;
  return {
    name: input.name,
    type: input.type,
    customer: party === undefined ? undefined : customer(party),
    subject:
      subject === undefined
        ? undefined
        : object(subject, (s) => ({
            kind: s.kind,
            label: s.label,
            identifiers: list(s.identifiers, identifier),
            attributes: record(s.attributes),
            plannedDestination: s.plannedDestination,
          })),
    description: input.description,
    place: input.place,
    calendar:
      calendar === undefined
        ? undefined
        : object(calendar, (c) => ({
            startDate: c.startDate,
            every: c.every,
            unit: c.unit,
            timeZone: c.timeZone,
          })),
    usage:
      usage === undefined
        ? undefined
        : object(usage, (u) => ({ every: u.every, unit: u.unit, startAt: u.startAt })),
    template:
      template === undefined
        ? undefined
        : object(template, (t) => ({ templateId: t.templateId, version: t.version })),
    promiseAfterMinutes: input.promiseAfterMinutes,
  };
}

const versioned = (input: DeactivatePreventivePlanInput) => ({
  idempotencyKey: input.idempotencyKey,
  planId: input.planId,
  expectedVersion: input.expectedVersion,
});

export const capture = {
  create: (input: CreatePreventivePlanInput) =>
    object(input, (i) => ({ idempotencyKey: i.idempotencyKey, ...content(i) })),
  revise: (input: RevisePreventivePlanInput) =>
    object(input, (i) => ({ ...versioned(i), ...content(i) })),
  deactivate: (input: DeactivatePreventivePlanInput) => object(input, versioned),
  reading: (input: RecordReadingInput) =>
    object(input, (i) => ({
      idempotencyKey: i.idempotencyKey,
      planId: i.planId,
      value: i.value,
    })),
  generate: (input: GenerateDueInput) =>
    object(input, (i) => ({ idempotencyKey: i.idempotencyKey, planId: i.planId })),
};
