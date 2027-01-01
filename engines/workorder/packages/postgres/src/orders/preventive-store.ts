/** Planes preventivos: las ocurrencias unicas impiden repetir una orden (S28, R8). */
import { PreventivePlan, PreventiveRules } from "@pazos-dev/workorder-core";
import type {
  ListedPreventiveOccurrence,
  ListedPreventivePlan,
  PreventiveChangeDto,
  PreventiveOccurrence,
  PreventivePlanId,
  PreventivePlanListCriteria,
  PreventivePlanRepository,
  PreventiveProgress,
  PreventiveVersion,
  StoredPreventivePlanDto,
  UsageReading,
} from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { encodeInstant, epochMs } from "./values.js";

interface PlanRow {
  readonly id: string;
  readonly position: string;
  readonly deactivated_ms: string | null;
  readonly deactivated_by: string | null;
  readonly versions: StoredPreventivePlanDto["versions"] | null;
}

interface OccurrenceRow {
  readonly sequence: string;
  readonly plan_id: string;
  readonly kind: PreventiveOccurrence["kind"];
  readonly due_date: string | null;
  readonly first_due_date: string | null;
  readonly threshold: string | null;
  readonly first_threshold: string | null;
  readonly covered: string;
  readonly plan_version: number;
  readonly order_id: string;
  readonly actor_id: string;
  readonly at_ms: string;
}

const storedContent = ({ content }: PreventiveVersion) => {
  const { usage } = content;
  return usage === undefined
    ? content
    : {
        ...content,
        usage: {
          unit: usage.unit,
          every: usage.every.toDecimal(),
          startAt: usage.startAt.toDecimal(),
        },
      };
};

const toPlan = ({ id, versions, deactivated_ms, deactivated_by }: PlanRow): PreventivePlan =>
  PreventivePlan.rehydrate({
    id,
    versions: versions ?? [],
    ...(deactivated_by === null
      ? {}
      : { deactivated: { at: Number(deactivated_ms), actorId: deactivated_by } }),
  });

function toOccurrence(row: OccurrenceRow): PreventiveOccurrence {
  const common = {
    planId: row.plan_id,
    planVersion: row.plan_version,
    orderId: row.order_id,
    actorId: row.actor_id,
    at: Number(row.at_ms),
    covered: Number(row.covered),
  };
  return PreventiveRules.restoreOccurrence(
    row.kind === "calendar"
      ? {
          ...common,
          kind: "calendar",
          firstDueDate: row.first_due_date ?? "",
          dueDate: row.due_date ?? "",
        }
      : {
          ...common,
          kind: "usage",
          firstThreshold: row.first_threshold ?? "",
          threshold: row.threshold ?? "",
        },
  );
}

export class PgPreventivePlanRepository implements PreventivePlanRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(plan: PreventivePlan): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    // El contador queda bloqueado hasta confirmar: nadie confirma despues una posicion menor.
    const { rows } = await this.#session.query<{ last_position: string }>(
      `insert into workorder.preventive_counters as counter (company_id, last_position)
       values ($1, 1)
       on conflict (company_id) do update set last_position = counter.last_position + 1
       returning last_position`,
      [companyId],
    );
    const inserted = await this.#session.query(
      `insert into workorder.preventive_plans (company_id, id, position) values ($1, $2, $3)
       on conflict (company_id, id) do nothing`,
      [companyId, plan.id.value, rows[0]?.last_position],
    );
    if (inserted.rowCount !== 1) return false;
    for (const version of plan.versions) await this.#append(plan.id.value, version);
    return true;
  }

  async appendVersion(
    id: PreventivePlanId,
    change: PreventiveChangeDto,
    expectedVersion: number,
  ): Promise<boolean> {
    const current = await this.#current(id, expectedVersion);
    const next = current?.revise(change).versions.at(-1);
    return next !== undefined && this.#append(id.value, next);
  }

  async deactivate(
    id: PreventivePlanId,
    stamp: { readonly at: Date; readonly actorId: string },
    expectedVersion: number,
  ): Promise<boolean> {
    const deactivated = (await this.#current(id, expectedVersion))?.deactivate(stamp).deactivated;
    if (deactivated === undefined) return false;
    const { companyId } = this.#session.requireScope();
    const updated = await this.#session.query(
      `update workorder.preventive_plans set deactivated_at = $3, deactivated_by = $4
        where company_id = $1 and id = $2 and deactivated_at is null`,
      [companyId, id.value, encodeInstant(deactivated.at), deactivated.actorId],
    );
    return updated.rowCount === 1;
  }

  async findById(id: PreventivePlanId): Promise<PreventivePlan | null> {
    const { companyId } = this.#session.requireScope();
    const [found] = await this.#select("p.company_id = $1 and p.id = $2", [companyId, id.value]);
    return found?.plan ?? null;
  }

  /** El bloqueo se toma antes de leer: lo leido incluye lo que confirmo quien lo tenia. */
  async findForUpdate(id: PreventivePlanId): Promise<PreventivePlan | null> {
    const { companyId } = this.#session.requireScope();
    await this.#session.query(
      "select 1 from workorder.preventive_plans where company_id = $1 and id = $2 for no key update",
      [companyId, id.value],
    );
    return this.findById(id);
  }

  async list(
    criteria: PreventivePlanListCriteria,
    limit: number,
    afterPosition = 0,
  ): Promise<readonly ListedPreventivePlan[]> {
    const filter = this.#where(criteria);
    const next = filter.values.length;
    return this.#select(
      `${filter.text} and p.position > $${next + 1} order by p.position limit $${next + 2}`,
      [...filter.values, afterPosition, limit],
    );
  }

  async count(criteria: PreventivePlanListCriteria): Promise<number> {
    const filter = this.#where(criteria);
    const { rows } = await this.#session.query<{ total: number }>(
      `select count(*)::int as total from workorder.preventive_plans p where ${filter.text}`,
      filter.values,
    );
    return rows[0]?.total ?? 0;
  }

  async progress(id: PreventivePlanId): Promise<PreventiveProgress> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<{
      reading: string | null;
      due_date: string | null;
      threshold: string | null;
    }>(
      `select
         (select value::text from workorder.preventive_readings
           where company_id = $1 and plan_id = $2 order by sequence desc limit 1) as reading,
         to_char(max(due_date), 'YYYY-MM-DD') as due_date, max(threshold)::text as threshold
         from workorder.preventive_occurrences where company_id = $1 and plan_id = $2`,
      [companyId, id.value],
    );
    const { reading = null, due_date = null, threshold = null } = rows[0] ?? {};
    return PreventiveRules.restoreProgress({
      lastReading: reading ?? undefined,
      lastDueDate: due_date ?? undefined,
      lastThreshold: threshold ?? undefined,
    });
  }

  async appendReading(id: PreventivePlanId, reading: UsageReading): Promise<void> {
    const { companyId } = this.#session.requireScope();
    // El plan bloqueado serializa la secuencia.
    await this.#session.query(
      `insert into workorder.preventive_readings
         (company_id, plan_id, sequence, value, actor_id, at)
       select $1, $2, coalesce(max(sequence), 0) + 1, $3, $4, $5
         from workorder.preventive_readings where company_id = $1 and plan_id = $2`,
      [companyId, id.value, reading.value.toDecimal(), reading.actorId, encodeInstant(reading.at)],
    );
  }

  async insertOccurrence(occurrence: PreventiveOccurrence): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const calendar = occurrence.kind === "calendar" ? occurrence : undefined;
    const usage = occurrence.kind === "usage" ? occurrence : undefined;
    const inserted = await this.#session.query(
      `insert into workorder.preventive_occurrences
         (company_id, plan_id, sequence, kind, due_date, first_due_date, threshold,
          first_threshold, covered, plan_version, order_id, actor_id, at)
       select $1, $2, coalesce(max(sequence), 0) + 1, $3, $4::date, $5::date, $6::numeric,
              $7::numeric, $8::bigint, $9::integer, $10, $11, $12::timestamptz
         from workorder.preventive_occurrences where company_id = $1 and plan_id = $2
       on conflict do nothing`,
      [
        companyId,
        occurrence.planId,
        occurrence.kind,
        calendar?.dueDate ?? null,
        calendar?.firstDueDate ?? null,
        usage?.threshold.toDecimal() ?? null,
        usage?.firstThreshold.toDecimal() ?? null,
        occurrence.covered,
        occurrence.planVersion,
        occurrence.orderId,
        occurrence.actorId,
        encodeInstant(occurrence.at),
      ],
    );
    return inserted.rowCount === 1;
  }

  async listOccurrences(
    id: PreventivePlanId,
    limit: number,
    afterPosition = 0,
  ): Promise<readonly ListedPreventiveOccurrence[]> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<OccurrenceRow>(
      `select sequence, plan_id, kind, to_char(due_date, 'YYYY-MM-DD') as due_date,
              to_char(first_due_date, 'YYYY-MM-DD') as first_due_date, threshold::text,
              first_threshold::text, covered, plan_version, order_id, actor_id,
              ${epochMs("at")} as at_ms
         from workorder.preventive_occurrences
        where company_id = $1 and plan_id = $2 and sequence > $3
        order by sequence limit $4`,
      [companyId, id.value, afterPosition, limit],
    );
    return rows.map((row) => ({ position: Number(row.sequence), occurrence: toOccurrence(row) }));
  }

  async countOccurrences(id: PreventivePlanId): Promise<number> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<{ total: number }>(
      `select count(*)::int as total from workorder.preventive_occurrences
        where company_id = $1 and plan_id = $2`,
      [companyId, id.value],
    );
    return rows[0]?.total ?? 0;
  }

  #where({ active }: PreventivePlanListCriteria) {
    const { companyId } = this.#session.requireScope();
    return active === undefined
      ? { text: "p.company_id = $1", values: [companyId] }
      : {
          text: "p.company_id = $1 and (p.deactivated_at is null) = $2::boolean",
          values: [companyId, active],
        };
  }

  /** El plan bloqueado, solo si sigue vigente en `expectedVersion`. */
  async #current(id: PreventivePlanId, expectedVersion: number): Promise<PreventivePlan | null> {
    const current = await this.findForUpdate(id);
    return current?.version === expectedVersion && current.deactivated === undefined
      ? current
      : null;
  }

  async #append(planId: string, version: PreventiveVersion): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.preventive_plan_versions
         (company_id, plan_id, version, content, actor_id, at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (company_id, plan_id, version) do nothing`,
      [
        companyId,
        planId,
        version.version,
        JSON.stringify(storedContent(version)),
        version.actorId,
        encodeInstant(version.at),
      ],
    );
    return inserted.rowCount === 1;
  }

  async #select(tail: string, values: unknown[]) {
    const { rows } = await this.#session.query<PlanRow>(
      `select p.id, p.position, ${epochMs("p.deactivated_at")} as deactivated_ms,
              p.deactivated_by,
              (select jsonb_agg(jsonb_build_object('content', v.content, 'actorId', v.actor_id,
                 'at', ${epochMs("v.at")}) order by v.version)
                 from workorder.preventive_plan_versions v
                where v.company_id = p.company_id and v.plan_id = p.id) as versions
         from workorder.preventive_plans p
        where ${tail}`,
      values,
    );
    return rows.map((row) => ({ position: Number(row.position), plan: toPlan(row) }));
  }
}
