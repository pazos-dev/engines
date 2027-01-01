import type {
  PreventiveContent,
  PreventiveOccurrence,
  PreventivePlan,
  PreventiveProgress,
} from "../../domain/index.js";
import type {
  PreventiveContentViewDto,
  PreventiveOccurrenceDto,
  PreventivePlanDto,
  PreventivePlanViewDto,
} from "./dto.js";

function contentToDto({ usage, ...content }: PreventiveContent): PreventiveContentViewDto {
  if (usage === undefined) return content;
  const { every, unit, startAt } = usage;
  return {
    ...content,
    usage: { every: every.toDecimal(), unit, startAt: startAt.toDecimal() },
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

export function planToDto(plan: PreventivePlan): PreventivePlanDto {
  const { deactivated, version } = plan;
  return {
    id: plan.id.value,
    version,
    ...contentToDto(plan.content),
    versions: plan.versions.map((entry) => ({
      version: entry.version,
      ...contentToDto(entry.content),
      actorId: entry.actorId,
      at: iso(entry.at),
    })),
    ...(deactivated === undefined
      ? {}
      : { deactivated: { at: iso(deactivated.at), actorId: deactivated.actorId } }),
  };
}

export function planViewToDto(
  plan: PreventivePlan,
  { lastReading, lastDueDate, lastThreshold }: PreventiveProgress,
): PreventivePlanViewDto {
  return {
    ...planToDto(plan),
    ...(lastReading === undefined ? {} : { lastReading: lastReading.toDecimal() }),
    ...(lastDueDate === undefined ? {} : { lastDueDate }),
    ...(lastThreshold === undefined ? {} : { lastThreshold: lastThreshold.toDecimal() }),
  };
}

export function occurrenceToDto(occurrence: PreventiveOccurrence): PreventiveOccurrenceDto {
  const { planId, planVersion, orderId, actorId, covered } = occurrence;
  const common = { planId, planVersion, orderId, actorId, covered, at: iso(occurrence.at) };
  if (occurrence.kind === "calendar") {
    const { kind, firstDueDate, dueDate } = occurrence;
    return { ...common, kind, firstDueDate, dueDate };
  }
  return {
    ...common,
    kind: occurrence.kind,
    firstThreshold: occurrence.firstThreshold.toDecimal(),
    threshold: occurrence.threshold.toDecimal(),
  };
}
