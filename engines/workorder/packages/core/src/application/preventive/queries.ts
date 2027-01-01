import { CompanyScope, PreventivePlanId } from "../../domain/index.js";
import type { PreventivePlan } from "../../domain/index.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { HistoryEntry, WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import { pageWindow } from "../shared/pagination/index.js";
import type { CursorPage, PageRequest } from "../shared/index.js";
import type {
  PreventiveOccurrenceDto,
  PreventivePlanListFilter,
  PreventivePlanViewDto,
} from "./dto.js";
import { occurrenceToDto, planViewToDto } from "./mappers.js";

export class PreventiveQueries {
  private constructor() {}

  /** null si el plan no existe en la empresa. */
  static async getPlan(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    planId: string,
  ): Promise<PreventivePlanViewDto | null> {
    const id = new PreventivePlanId(planId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const plan = await tx.preventivePlans.findById(id);
      return plan === null ? null : view(tx, plan);
    });
  }

  /** En orden de creacion. */
  static async listPlans(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    filter: PreventivePlanListFilter = {},
    page: PageRequest = {},
  ): Promise<CursorPage<PreventivePlanViewDto>> {
    const criteria = normalizeFilter(filter);
    const { companyId } = CompanyScope.from(scope);
    const window = pageWindow(page, { companyId, list: "preventive-plans", filter: criteria });
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const found = await tx.preventivePlans.list(criteria, window.limit + 1, window.after);
      const visible = found.slice(0, window.limit);
      const last = visible.at(-1);
      const items: PreventivePlanViewDto[] = [];
      // De a uno: la unidad de trabajo usa una sola conexion.
      for (const { plan } of visible) items.push(await view(tx, plan));
      return {
        items,
        ...(found.length > window.limit && last !== undefined
          ? { nextCursor: window.encode(last.position) }
          : {}),
        ...(window.includeTotal ? { total: await tx.preventivePlans.count(criteria) } : {}),
      };
    });
  }

  /** Las ordenes que genero el plan, en el orden en que las genero. */
  static async listOccurrences(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    planId: string,
    page: PageRequest = {},
  ): Promise<CursorPage<PreventiveOccurrenceDto>> {
    const id = new PreventivePlanId(planId);
    const { companyId } = CompanyScope.from(scope);
    const window = pageWindow(page, { companyId, list: "preventive-occurrences", planId });
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const found = await tx.preventivePlans.listOccurrences(id, window.limit + 1, window.after);
      const visible = found.slice(0, window.limit);
      const last = visible.at(-1);
      return {
        items: visible.map(({ occurrence }) => occurrenceToDto(occurrence)),
        ...(found.length > window.limit && last !== undefined
          ? { nextCursor: window.encode(last.position) }
          : {}),
        ...(window.includeTotal ? { total: await tx.preventivePlans.countOccurrences(id) } : {}),
      };
    });
  }

  /** null si el plan no existe en la empresa. */
  static async planHistory(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    planId: string,
  ): Promise<readonly HistoryEntry[] | null> {
    const { value: id } = new PreventivePlanId(planId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const entries = await tx.history.list({ kind: "preventive_plan", id });
      return entries.length === 0 ? null : entries;
    });
  }
}

async function view(
  tx: WorkOrderTransaction,
  plan: PreventivePlan,
): Promise<PreventivePlanViewDto> {
  return planViewToDto(plan, await tx.preventivePlans.progress(plan.id));
}

function normalizeFilter(filter: PreventivePlanListFilter): PreventivePlanListFilter {
  const invalid = (detail: string) => WorkOrderApplicationError.invalidQuery(detail);
  if (typeof filter !== "object" || filter === null) throw invalid("filter must be an object");
  const { active } = filter;
  if (active === undefined) return {};
  if (typeof active !== "boolean") throw invalid("active must be a boolean");
  return { active };
}
