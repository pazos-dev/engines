import { WorkTemplate } from "@pazos-dev/workorder-core";
import type {
  ListedTemplate,
  StoredTemplateDto,
  TemplateContentDto,
  TemplateId,
  TemplateLine,
  TemplateListCriteria,
  TemplateRepository,
  TemplateVersion,
} from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { encodeInstant, epochMs } from "./values.js";

interface TemplateRow {
  readonly id: string;
  readonly position: string;
  readonly retired_ms: string | null;
  readonly retired_by: string | null;
  readonly versions: StoredTemplateDto["versions"];
}

const storedLine = (line: TemplateLine) => ({
  ...line,
  quantity: line.quantity.toDecimal(),
  materials: line.materials.map((material) => ({
    ...material,
    quantity: material.quantity.toDecimal(),
  })),
});

const toTemplate = ({ id, versions, retired_ms, retired_by }: TemplateRow): WorkTemplate =>
  WorkTemplate.rehydrate({
    id,
    versions: versions ?? [],
    ...(retired_by === null ? {} : { retired: { at: Number(retired_ms), actorId: retired_by } }),
  });

/** Las versiones solo se agregan y la fila de la plantilla solo cambia al retirarla (S25). */
export class PgTemplateRepository implements TemplateRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(template: WorkTemplate): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    // El contador queda bloqueado hasta confirmar: nadie confirma despues una posicion menor.
    const { rows } = await this.#session.query<{ last_position: string }>(
      `insert into workorder.template_counters as counter (company_id, last_position)
       values ($1, 1)
       on conflict (company_id) do update set last_position = counter.last_position + 1
       returning last_position`,
      [companyId],
    );
    const inserted = await this.#session.query(
      `insert into workorder.work_templates (company_id, id, position) values ($1, $2, $3)
       on conflict (company_id, id) do nothing`,
      [companyId, template.id.value, rows[0]?.last_position],
    );
    if (inserted.rowCount !== 1) return false;
    for (const version of template.versions) await this.#append(template.id.value, version);
    return true;
  }

  async appendVersion(
    id: TemplateId,
    content: TemplateContentDto,
    expectedVersion: number,
  ): Promise<boolean> {
    const current = await this.#current(id, expectedVersion);
    const next = current?.revise(content).versions.at(-1);
    return next !== undefined && this.#append(id.value, next);
  }

  async retire(
    id: TemplateId,
    retirement: { readonly at: Date; readonly actorId: string },
    expectedVersion: number,
  ): Promise<boolean> {
    const retired = (await this.#current(id, expectedVersion))?.retire(retirement).retired;
    if (retired === undefined) return false;
    const { companyId } = this.#session.requireScope();
    const updated = await this.#session.query(
      `update workorder.work_templates set retired_at = $3, retired_by = $4
        where company_id = $1 and id = $2 and retired_at is null`,
      [companyId, id.value, encodeInstant(retired.at), retired.actorId],
    );
    return updated.rowCount === 1;
  }

  async findById(id: TemplateId): Promise<WorkTemplate | null> {
    const { companyId } = this.#session.requireScope();
    const [found] = await this.#select("t.company_id = $1 and t.id = $2", [companyId, id.value]);
    return found?.template ?? null;
  }

  /** El bloqueo se toma antes de leer: lo leido incluye lo que confirmo quien lo tenia. */
  async findForUpdate(id: TemplateId): Promise<WorkTemplate | null> {
    const { companyId } = this.#session.requireScope();
    await this.#session.query(
      "select 1 from workorder.work_templates where company_id = $1 and id = $2 for no key update",
      [companyId, id.value],
    );
    return this.findById(id);
  }

  async list(
    criteria: TemplateListCriteria,
    limit: number,
    afterPosition = 0,
  ): Promise<readonly ListedTemplate[]> {
    const filter = this.#where(criteria);
    const next = filter.values.length;
    return this.#select(
      `${filter.text} and t.position > $${next + 1} order by t.position limit $${next + 2}`,
      [...filter.values, afterPosition, limit],
    );
  }

  async count(criteria: TemplateListCriteria): Promise<number> {
    const filter = this.#where(criteria);
    const { rows } = await this.#session.query<{ total: number }>(
      `select count(*)::int as total from workorder.work_templates t where ${filter.text}`,
      filter.values,
    );
    return rows[0]?.total ?? 0;
  }

  #where({ retired }: TemplateListCriteria) {
    const { companyId } = this.#session.requireScope();
    return retired === undefined
      ? { text: "t.company_id = $1", values: [companyId] }
      : {
          text: "t.company_id = $1 and (t.retired_at is not null) = $2::boolean",
          values: [companyId, retired],
        };
  }

  /** La plantilla bloqueada, solo si sigue vigente en `expectedVersion`. */
  async #current(id: TemplateId, expectedVersion: number): Promise<WorkTemplate | null> {
    const current = await this.findForUpdate(id);
    return current?.version === expectedVersion && current.retired === undefined ? current : null;
  }

  async #append(templateId: string, version: TemplateVersion): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.work_template_versions
         (company_id, template_id, version, name, lines, actor_id, at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (company_id, template_id, version) do nothing`,
      [
        companyId,
        templateId,
        version.version,
        version.name,
        JSON.stringify(version.lines.map(storedLine)),
        version.actorId,
        encodeInstant(version.at),
      ],
    );
    return inserted.rowCount === 1;
  }

  async #select(tail: string, values: unknown[]) {
    const { rows } = await this.#session.query<TemplateRow>(
      `select t.id, t.position, ${epochMs("t.retired_at")} as retired_ms, t.retired_by,
              (select jsonb_agg(jsonb_build_object('name', v.name, 'lines', v.lines,
                 'actorId', v.actor_id, 'at', ${epochMs("v.at")}) order by v.version)
                 from workorder.work_template_versions v
                where v.company_id = t.company_id and v.template_id = t.id) as versions
         from workorder.work_templates t
        where ${tail}`,
      values,
    );
    return rows.map((row) => ({ position: Number(row.position), template: toTemplate(row) }));
  }
}
