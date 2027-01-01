/** Captura de la entrada de los comandos de tiempo, como la de las ordenes. */
import { date, object } from "../orders/capture.js";
import type {
  AddManualTimeInput,
  CorrectTimeInput,
  StartTimerInput,
  TimeEntryChangeInput,
} from "./dto.js";

const period = (value: { readonly from: Date; readonly to: Date }) =>
  object(value, (p) => ({ from: date(p.from), to: date(p.to) }));

const timeTarget = (input: StartTimerInput) => ({
  idempotencyKey: input.idempotencyKey,
  orderId: input.orderId,
  lineId: input.lineId,
  technicianId: input.technicianId,
});

const timeEntry = (input: TimeEntryChangeInput) => ({
  idempotencyKey: input.idempotencyKey,
  entryId: input.entryId,
  expectedVersion: input.expectedVersion,
});

export const capture = {
  startTimer: (input: StartTimerInput) => object(input, timeTarget),
  addManualTime: (input: AddManualTimeInput) =>
    object(input, (i) => ({ ...timeTarget(i), from: date(i.from), to: date(i.to) })),
  timeEntry: (input: TimeEntryChangeInput) => object(input, timeEntry),
  correctTime: (input: CorrectTimeInput) =>
    object(input, (i) => ({
      ...timeEntry(i),
      // El spread convierte los huecos en undefined, que map saltearia.
      periods: Array.isArray(i.periods) ? [...i.periods].map(period) : i.periods,
      reason: i.reason,
    })),
};
