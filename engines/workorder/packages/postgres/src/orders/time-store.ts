/** Cargas de tiempo: lo medido queda fijo al cortar y las correcciones solo se agregan (R8). */
import { TimeEntry } from "@pazos-dev/workorder-core";
import type {
  ListedTimeEntry,
  OrderId,
  StoredTimeEntryDto,
  TimeEntryId,
  TimeEntryRepository,
  TimeListCriteria,
} from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { encodeInstant, epochMs } from "./values.js";

interface TimeEntryRow {
  readonly id: string;
  readonly order_id: string;
  readonly line_id: string;
  readonly technician_id: string;
  readonly source: StoredTimeEntryDto["source"];
  readonly status: StoredTimeEntryDto["status"];
  readonly version: number;
  readonly periods: StoredTimeEntryDto["periods"];
  readonly corrections: StoredTimeEntryDto["corrections"] | null;
  readonly created_by: string;
  readonly created_ms: string;
  readonly position: string;
}

const toEntry = (row: TimeEntryRow): TimeEntry =>
  TimeEntry.rehydrate({
    id: row.id,
    orderId: row.order_id,
    lineId: row.line_id,
    technicianId: row.technician_id,
    source: row.source,
    status: row.status,
    version: row.version,
    periods: row.periods,
    corrections: row.corrections ?? [],
    createdBy: row.created_by,
    createdAt: Number(row.created_ms),
  });

/** Columnas que cambian con la carga: estado, version, periodos, total cerrado y lo que corre. */
function changingValues(entry: TimeEntry): unknown[] {
  const counted = entry.effectivePeriods.reduce(
    (total, { from, to }) => total + (to === undefined ? 0 : to - from),
    0,
  );
  const running = entry.status === "running" ? entry.periods.at(-1) : undefined;
  return [
    entry.status,
    entry.version,
    JSON.stringify(entry.periods),
    counted,
    running === undefined ? null : encodeInstant(running.from),
  ];
}

export class PgTimeEntryRepository implements TimeEntryRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(entry: TimeEntry): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    // El contador queda bloqueado hasta confirmar: nadie confirma despues una posicion menor.
    const { rows } = await this.#session.query<{ last_position: string }>(
      `insert into workorder.time_counters as counter (company_id, last_position)
       values ($1, 1)
       on conflict (company_id) do update set last_position = counter.last_position + 1
       returning last_position`,
      [companyId],
    );
    const inserted = await this.#session.query(
      `insert into workorder.time_entries
         (company_id, id, order_id, line_id, technician_id, source, created_by, created_at,
          position, status, version, periods, counted_ms, open_since)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (company_id, id) do nothing`,
      [
        companyId,
        entry.id.value,
        entry.orderId.value,
        entry.lineId.value,
        entry.technicianId,
        entry.source,
        entry.createdBy,
        encodeInstant(entry.createdAt),
        rows[0]?.last_position,
        ...changingValues(entry),
      ],
    );
    return inserted.rowCount === 1;
  }

  async update(entry: TimeEntry, expectedVersion: number): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const updated = await this.#session.query(
      `update workorder.time_entries
          set (status, version, periods, counted_ms, open_since) = ($4, $5, $6, $7, $8)
        where company_id = $1 and id = $2 and version = $3`,
      [companyId, entry.id.value, expectedVersion, ...changingValues(entry)],
    );
    if (updated.rowCount !== 1) return false;
    const correction = entry.corrections.at(-1);
    if (correction !== undefined) {
      await this.#session.query(
        `insert into workorder.time_corrections
           (company_id, entry_id, number, periods, reason, actor_id, at)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (company_id, entry_id, number) do nothing`,
        [
          companyId,
          entry.id.value,
          entry.corrections.length,
          JSON.stringify(correction.periods),
          correction.reason,
          correction.actorId,
          encodeInstant(correction.at),
        ],
      );
    }
    return true;
  }

  async findById(id: TimeEntryId): Promise<TimeEntry | null> {
    const { companyId } = this.#session.requireScope();
    const [found] = await this.#select("t.company_id = $1 and t.id = $2", [companyId, id.value]);
    return found?.entry ?? null;
  }

  async listByOrder(orderId: OrderId): Promise<readonly TimeEntry[]> {
    const filter = this.#where({ orderId: orderId.value });
    const found = await this.#select(`${filter.text} order by t.position`, filter.values);
    return found.map(({ entry }) => entry);
  }

  async list(
    criteria: TimeListCriteria,
    limit: number,
    afterPosition = 0,
  ): Promise<readonly ListedTimeEntry[]> {
    const filter = this.#where(criteria);
    const next = filter.values.length;
    return this.#select(
      `${filter.text} and t.position > $${next + 1} order by t.position limit $${next + 2}`,
      [...filter.values, afterPosition, limit],
    );
  }

  async count(criteria: TimeListCriteria): Promise<number> {
    const filter = this.#where(criteria);
    const { rows } = await this.#session.query<{ total: number }>(
      `select count(*)::int as total from workorder.time_entries t where ${filter.text}`,
      filter.values,
    );
    return rows[0]?.total ?? 0;
  }

  async sumMs(criteria: TimeListCriteria, at: Date): Promise<number> {
    const filter = this.#where(criteria);
    const now = `$${filter.values.length + 1}::bigint`;
    // greatest ignora los null: sin periodo abierto no suma nada.
    const { rows } = await this.#session.query<{ total: string }>(
      `select coalesce(sum(t.counted_ms
                + coalesce(greatest(${now} - ${epochMs("t.open_since")}, 0), 0)), 0) as total
         from workorder.time_entries t where ${filter.text}`,
      [...filter.values, at.getTime()],
    );
    return Number(rows[0]?.total);
  }

  #where({ orderId, lineId, technicianId, open }: TimeListCriteria) {
    const values: unknown[] = [this.#session.requireScope().companyId];
    const clauses = ["t.company_id = $1"];
    const add = (value: unknown, clause: (parameter: string) => string) => {
      if (value === undefined) return;
      values.push(value);
      clauses.push(clause(`$${values.length}`));
    };
    add(orderId, (p) => `t.order_id = ${p}`);
    add(lineId, (p) => `t.line_id = ${p}`);
    add(technicianId, (p) => `t.technician_id = ${p}`);
    add(open, (p) => `(t.status <> 'stopped') = ${p}::boolean`);
    return { text: clauses.join(" and "), values };
  }

  async #select(tail: string, values: unknown[]) {
    const { rows } = await this.#session.query<TimeEntryRow>(
      `select t.id, t.order_id, t.line_id, t.technician_id, t.source, t.status, t.version,
              t.periods, t.created_by, ${epochMs("t.created_at")} as created_ms, t.position,
              (select jsonb_agg(jsonb_build_object('periods', c.periods, 'reason', c.reason,
                 'actorId', c.actor_id, 'at', ${epochMs("c.at")}) order by c.number)
                 from workorder.time_corrections c
                where c.company_id = t.company_id and c.entry_id = t.id) as corrections
         from workorder.time_entries t
        where ${tail}`,
      values,
    );
    return rows.map((row) => ({ position: Number(row.position), entry: toEntry(row) }));
  }
}
