import { PreventivePlan, PreventivePlanError, PreventivePlanId } from "../../domain/index.js";
import { PreventiveRules } from "../../domain/index.js";
import type { CompanyScope, PlanTemplate, PreventiveContentDto } from "../../domain/index.js";
import { runCommand } from "../orders/command-support.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import { copyFromTemplate } from "../templates/copy.js";
import { capture } from "./capture.js";
import type {
  CreatePreventivePlanInput,
  DeactivatePreventivePlanInput,
  GenerateDueInput,
  GenerateDueResult,
  PreventivePlanChangeResult,
  PreventivePlanDto,
  RecordReadingInput,
  RevisePreventivePlanInput,
  UsageReadingDto,
  UsageReadingResult,
} from "./dto.js";
import { openDueOrder } from "./generate.js";
import { occurrenceToDto, planToDto } from "./mappers.js";

/** Comandos de planes preventivos (S28). El motor no tiene reloj: el host pide generar. */
export class PreventiveCommands {
  private constructor() {}

  static async createPlan(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: CreatePreventivePlanInput,
  ): Promise<PreventivePlanChangeResult> {
    const { idempotencyKey, ...content } = capture.create(input);
    const { status, value } = await runCommand<PreventivePlanDto>(
      unitOfWork,
      scope,
      "create-preventive-plan",
      idempotencyKey,
      content,
      async (tx, actorId, at) => {
        const id = tx.idGenerator.newId();
        const plan = PreventivePlan.create({ id, content, at, actorId });
        await requireTemplate(tx, plan.content.template);
        if (!(await tx.preventivePlans.insert(plan))) throw WorkOrderApplicationError.idTaken();
        return effect(plan);
      },
    );
    return { status, plan: value };
  }

  /** Lo ya generado no cambia ni se repite: los vencimientos cubiertos siguen cubiertos. */
  static async revisePlan(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RevisePreventivePlanInput,
  ): Promise<PreventivePlanChangeResult> {
    const { idempotencyKey, planId, expectedVersion, ...content } = capture.revise(input);
    const { status, value } = await runCommand<PreventivePlanDto>(
      unitOfWork,
      scope,
      "revise-preventive-plan",
      idempotencyKey,
      { planId, expectedVersion, ...(content satisfies PreventiveContentDto) },
      async (tx, actorId, at) => {
        const current = await lockVersion(tx, planId, expectedVersion);
        const change = { content, at, actorId };
        const next = current.revise(change);
        await requireTemplate(tx, next.content.template);
        if (!(await tx.preventivePlans.appendVersion(current.id, change, expectedVersion))) {
          throw PreventivePlanError.lostChange(expectedVersion);
        }
        return effect(next);
      },
    );
    return { status, plan: value };
  }

  static async deactivatePlan(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: DeactivatePreventivePlanInput,
  ): Promise<PreventivePlanChangeResult> {
    const { idempotencyKey, planId, expectedVersion } = capture.deactivate(input);
    const { status, value } = await runCommand<PreventivePlanDto>(
      unitOfWork,
      scope,
      "deactivate-preventive-plan",
      idempotencyKey,
      { planId, expectedVersion },
      async (tx, actorId, at) => {
        const current = await lockVersion(tx, planId, expectedVersion);
        const next = current.deactivate({ at, actorId });
        const stamp = { at, actorId };
        if (!(await tx.preventivePlans.deactivate(current.id, stamp, expectedVersion))) {
          throw PreventivePlanError.lostChange(expectedVersion);
        }
        return effect(next);
      },
    );
    return { status, plan: value };
  }

  /** La lectura no genera nada por si sola; menor que la ultima se rechaza. */
  static async recordReading(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RecordReadingInput,
  ): Promise<UsageReadingResult> {
    const { idempotencyKey, planId, value: reading } = capture.reading(input);
    const { status, value } = await runCommand<UsageReadingDto>(
      unitOfWork,
      scope,
      "record-usage-reading",
      idempotencyKey,
      { planId, value: reading },
      async (tx, actorId, at) => {
        const plan = await lockPlan(tx, planId);
        plan.requireActive();
        if (plan.content.usage === undefined) throw PreventivePlanError.usageNotTracked();
        const { lastReading } = await tx.preventivePlans.progress(plan.id);
        const accepted = PreventiveRules.requireReading(reading, lastReading);
        await tx.preventivePlans.appendReading(plan.id, {
          value: accepted,
          at: at.getTime(),
          actorId,
        });
        const result = { planId, value: accepted.toDecimal(), at: at.toISOString(), actorId };
        return { ...effect(plan), result };
      },
    );
    return { status, reading: value };
  }

  /**
   * Abre como mucho una orden con todo lo vencido del plan, con una ocurrencia por disparador. El
   * plan queda bloqueado y lo cubierto es permanente: repetir, aun con otra clave, no duplica.
   */
  static async generateDue(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: GenerateDueInput,
  ): Promise<GenerateDueResult> {
    const { idempotencyKey, planId } = capture.generate(input);
    const { status, value } = await runCommand<Omit<GenerateDueResult, "status">>(
      unitOfWork,
      scope,
      "generate-preventive",
      idempotencyKey,
      { planId },
      async (tx, actorId, at) => {
        const plan = await lockPlan(tx, planId);
        const progress = await tx.preventivePlans.progress(plan.id);
        const dues = plan.due(at, progress);
        const opened =
          dues.length === 0 ? undefined : await openDueOrder(tx, plan, dues, actorId, at);
        const orders = opened === undefined ? [] : [opened.order];
        const occurrences = (opened?.occurrences ?? []).map(occurrenceToDto);
        return {
          ...effect(plan),
          result: { orders, occurrences },
          details: { occurrences },
          // Consultar sin nada vencido no es un hecho.
          audited: opened !== undefined,
        };
      },
    );
    return { status, ...value };
  }
}

async function lockPlan(tx: WorkOrderTransaction, planId: string): Promise<PreventivePlan> {
  const plan = await tx.preventivePlans.findForUpdate(new PreventivePlanId(planId));
  if (plan === null) throw WorkOrderApplicationError.preventivePlanNotFound();
  return plan;
}

async function lockVersion(
  tx: WorkOrderTransaction,
  planId: string,
  expectedVersion: number,
): Promise<PreventivePlan> {
  const plan = await lockPlan(tx, planId);
  plan.requireVersion(expectedVersion);
  return plan;
}

/** Al guardar, la plantilla debe existir y poder aplicarse; las lineas se copian al generar. */
async function requireTemplate(
  tx: WorkOrderTransaction,
  template: PlanTemplate | undefined,
): Promise<void> {
  if (template !== undefined) await copyFromTemplate(tx, template);
}

/** El historial del plan anota la version vigente. */
function effect(plan: PreventivePlan) {
  return {
    subject: { kind: "preventive_plan" as const, id: plan.id.value },
    revision: plan.version,
    result: planToDto(plan),
  };
}
