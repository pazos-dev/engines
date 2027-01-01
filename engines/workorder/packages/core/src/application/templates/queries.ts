import { CompanyScope, TemplateId } from "../../domain/index.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { HistoryEntry, WorkOrderUnitOfWork } from "../orders/ports.js";
import { pageWindow } from "../shared/pagination/index.js";
import type { CursorPage, PageRequest } from "../shared/index.js";
import type { TemplateDto, TemplateListFilter } from "./dto.js";
import { templateToDto } from "./mappers.js";

/** Consultas de plantillas, siempre con todas sus versiones. */
export class TemplateQueries {
  private constructor() {}

  /** null si la plantilla no existe en la empresa. */
  static async getTemplate(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    templateId: string,
  ): Promise<TemplateDto | null> {
    const id = new TemplateId(templateId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const template = await tx.templates.findById(id);
      return template === null ? null : templateToDto(template);
    });
  }

  /** En orden de creacion. */
  static async listTemplates(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    filter: TemplateListFilter = {},
    page: PageRequest = {},
  ): Promise<CursorPage<TemplateDto>> {
    const criteria = normalizeFilter(filter);
    const { companyId } = CompanyScope.from(scope);
    const window = pageWindow(page, { companyId, list: "templates", filter: criteria });
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const found = await tx.templates.list(criteria, window.limit + 1, window.after);
      const visible = found.slice(0, window.limit);
      const last = visible.at(-1);
      return {
        items: visible.map(({ template }) => templateToDto(template)),
        ...(found.length > window.limit && last !== undefined
          ? { nextCursor: window.encode(last.position) }
          : {}),
        ...(window.includeTotal ? { total: await tx.templates.count(criteria) } : {}),
      };
    });
  }

  /** null si la plantilla no existe en la empresa. */
  static async templateHistory(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    templateId: string,
  ): Promise<readonly HistoryEntry[] | null> {
    const { value: id } = new TemplateId(templateId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const entries = await tx.history.list({ kind: "template", id });
      return entries.length === 0 ? null : entries;
    });
  }
}

function normalizeFilter(filter: TemplateListFilter): TemplateListFilter {
  const invalid = (detail: string) => WorkOrderApplicationError.invalidQuery(detail);
  if (typeof filter !== "object" || filter === null) throw invalid("filter must be an object");
  const { retired } = filter;
  if (retired === undefined) return {};
  if (typeof retired !== "boolean") throw invalid("retired must be a boolean");
  return { retired };
}
