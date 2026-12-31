import type { TemplateRepository } from "../../application/index.js";
import type { WorkTemplate } from "../../domain/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

export function createMemoryTemplateRepository(state: MemoryCompanyState): TemplateRepository {
  const select = (retired: boolean | undefined) =>
    [...state.templates.values()]
      .map((template, index) => ({ position: index + 1, template }))
      .filter(
        ({ template }) => retired === undefined || (template.retired !== undefined) === retired,
      );
  const replace = (
    id: string,
    expectedVersion: number,
    change: (current: WorkTemplate) => WorkTemplate,
  ) => {
    const current = state.templates.get(id);
    if (current?.version !== expectedVersion || current.retired !== undefined) return false;
    state.templates.set(id, change(current));
    return true;
  };
  return {
    async insert(template) {
      if (state.templates.has(template.id.value)) return false;
      state.templates.set(template.id.value, template);
      return true;
    },
    async appendVersion(id, content, expectedVersion) {
      return replace(id.value, expectedVersion, (current) => current.revise(content));
    },
    async retire(id, retirement, expectedVersion) {
      return replace(id.value, expectedVersion, (current) => current.retire(retirement));
    },
    async findById(id) {
      return state.templates.get(id.value) ?? null;
    },
    // Las transacciones en memoria ya estan serializadas.
    async findForUpdate(id) {
      return state.templates.get(id.value) ?? null;
    },
    async list({ retired }, limit, afterPosition = 0) {
      return select(retired)
        .filter(({ position }) => position > afterPosition)
        .slice(0, limit);
    },
    async count({ retired }) {
      return select(retired).length;
    },
  };
}
