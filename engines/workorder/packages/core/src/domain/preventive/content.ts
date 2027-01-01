/** Como nace el contenido de una version, con las mismas reglas que la orden que va a generar. */
import { Decimal } from "@pazos-dev/money";
import { WorkOrder } from "../orders/order.js";
import { OrderNumber } from "../orders/value-objects/order-number.js";
import { TextRules } from "../shared/rules/text.js";
import type { PreventiveContent, PreventiveContentDto, StoredPreventiveContentDto } from "./dto.js";
import { PreventivePlanError } from "./errors.js";
import { PreventiveRules } from "./rules.js";

const PROBE = "preventive-plan";

/** Abre una orden de prueba: lo que el dominio no aceptaria al generar se rechaza al guardar. */
function probe(content: PreventiveContentDto, at: Date, actorId: string): WorkOrder {
  const { type, customer, subject, description, place, promiseAfterMinutes } = content;
  const promisedAt = new Date(at.getTime() + promiseAfterMinutes * 60_000);
  if (
    !Number.isSafeInteger(promiseAfterMinutes) ||
    promiseAfterMinutes <= 0 ||
    !Number.isFinite(promisedAt.getTime())
  ) {
    throw PreventivePlanError.invalidPromiseDelay();
  }
  return WorkOrder.create({
    id: PROBE,
    number: new OrderNumber(1000),
    type,
    ...(customer === undefined ? {} : { customer }),
    ...(subject === undefined ? {} : { items: [{ ...subject, id: PROBE }] }),
    ...(description === undefined ? {} : { description }),
    ...(place === undefined ? {} : { place }),
    openedAt: at,
    openedBy: actorId,
    promisedAt,
  });
}

export function bornContent(
  dto: PreventiveContentDto,
  at: Date,
  actorId: string,
): PreventiveContent {
  const name = TextRules.requireText(dto.name, () => PreventivePlanError.invalidName());
  const calendar =
    dto.calendar === undefined ? undefined : PreventiveRules.requireCalendar(dto.calendar);
  const usage = dto.usage === undefined ? undefined : PreventiveRules.requireUsage(dto.usage);
  if (calendar === undefined && usage === undefined) throw PreventivePlanError.invalidTrigger();
  const order = probe(dto, at, actorId);
  const [item] = order.items;
  const { template } = dto;
  return Object.freeze({
    name,
    type: order.type,
    ...(order.customer === undefined ? {} : { customer: order.customer }),
    ...(item === undefined
      ? {}
      : {
          subject: Object.freeze({
            kind: item.kind,
            label: item.label,
            identifiers: item.identifiers,
            attributes: item.attributes,
            plannedDestination: item.plannedDestination,
          }),
        }),
    ...(order.description === undefined ? {} : { description: order.description }),
    ...(order.place === undefined ? {} : { place: order.place }),
    ...(calendar === undefined ? {} : { calendar }),
    ...(usage === undefined ? {} : { usage }),
    ...(template === undefined
      ? {}
      : {
          template: Object.freeze({
            templateId: template.templateId,
            ...(template.version === undefined ? {} : { version: template.version }),
          }),
        }),
    promiseAfterMinutes: dto.promiseAfterMinutes,
  });
}

export function restoredContent({
  usage,
  ...content
}: StoredPreventiveContentDto): PreventiveContentDto {
  if (usage === undefined) return content;
  return {
    ...content,
    usage: {
      unit: usage.unit,
      every: Decimal.fromDecimal(usage.every),
      startAt: Decimal.fromDecimal(usage.startAt),
    },
  };
}
