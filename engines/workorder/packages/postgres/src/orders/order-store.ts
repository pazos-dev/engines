import { OrderError, WorkOrderApplicationError } from "@pazos-dev/workorder-core";
import type { OrderListCriteria, OrderRepository, WorkOrder } from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { selectOrders } from "./order-read.js";
import { orderValues, writeParts } from "./order-write.js";
import { encodeBound } from "./values.js";

const COLUMNS = `customer, intake_id, original_order_id, description, place, opened_at, opened_by,
  promised_at, revision`;

const CLOSED = `exists (select 1 from workorder.order_closures c
  where c.company_id = o.company_id and c.order_id = o.id and c.reopened_at is null)`;

/** La finalizacion tecnica no se guarda (R1): se deriva de las lineas con la misma precedencia. */
const TECHNICAL_STATUS = `(select case
    when count(*) = 0 then 'open'
    when count(*) filter (where l.status <> 'cancelled') = 0 then 'cancelled'
    when bool_and(l.status in ('done', 'cancelled')) then 'done'
    when bool_or(l.status = 'in_progress') then 'in_progress'
    when bool_or(l.status = 'on_hold') then 'on_hold'
    when bool_or(l.status = 'done') then 'in_progress'
    else 'open' end
  from workorder.order_lines l where l.company_id = o.company_id and l.order_id = o.id)`;

function where(companyId: string, criteria: OrderListCriteria) {
  const values: unknown[] = [companyId];
  const clauses = ["o.company_id = $1"];
  const add = (value: unknown, clause: (parameter: string) => string) => {
    if (value === undefined) return;
    values.push(value);
    clauses.push(clause(`$${values.length}`));
  };
  const bound = (value: Date | undefined) => (value === undefined ? undefined : encodeBound(value));
  add(criteria.type, (p) => `o.type = ${p}`);
  add(criteria.partyId, (p) => `o.party_id = ${p}`);
  add(criteria.intakeId, (p) => `o.intake_id = ${p}`);
  add(criteria.originalOrderId, (p) => `o.original_order_id = ${p}`);
  add(criteria.closed, (p) => `${CLOSED} = ${p}::boolean`);
  add(criteria.technicalStatus, (p) => `${TECHNICAL_STATUS} = ${p}`);
  add(bound(criteria.promisedBefore), (p) => `o.promised_at < ${p}::timestamptz`);
  add(bound(criteria.promisedAtOrAfter), (p) => `o.promised_at >= ${p}::timestamptz`);
  add(bound(criteria.promisedAtOrBefore), (p) => `o.promised_at <= ${p}::timestamptz`);
  return { text: clauses.join(" and "), values };
}

/**
 * Bloquea la original y vuelve a comprobar que siga cerrada: una reapertura concurrente espera o
 * ya quedo a la vista (S31).
 */
async function requireClosedOriginal(session: PgSession, companyId: string, id: string) {
  const key = [companyId, id];
  await session.query(
    "select 1 from workorder.orders where company_id = $1 and id = $2 for share",
    key,
  );
  const { rows } = await session.query<{ closed: boolean }>(
    `select ${CLOSED} as closed from workorder.orders o where o.company_id = $1 and o.id = $2`,
    key,
  );
  if (rows[0]?.closed === false) throw OrderError.originalNotClosed();
}

export class PgOrderRepository implements OrderRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(order: WorkOrder): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const id = order.id.value;
    if (order.originalOrderId !== undefined) {
      await requireClosedOriginal(this.#session, companyId, order.originalOrderId.value);
    }
    // Sin destino de conflicto: un choque no aborta la transaccion y despues se distingue cual fue.
    const inserted = await this.#session.query(
      `insert into workorder.orders (company_id, id, number, type, ${COLUMNS})
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       on conflict do nothing`,
      [companyId, id, order.number.value, order.type, ...orderValues(order)],
    );
    if (inserted.rowCount !== 1) {
      const existing = await this.#session.query(
        "select 1 from workorder.orders where company_id = $1 and id = $2",
        [companyId, id],
      );
      if (existing.rowCount === 0) throw WorkOrderApplicationError.numberTaken();
      return false;
    }
    await writeParts(this.#session, companyId, order);
    return true;
  }

  async update(order: WorkOrder, expectedRevision: number): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const key = [companyId, order.id.value, expectedRevision];
    const updated = await this.#session.query(
      `update workorder.orders set (${COLUMNS}) = ($5, $6, $7, $8, $9, $10, $11, $12, $13)
        where company_id = $1 and id = $2 and revision = $3 and number = $4`,
      [...key, order.number.value, ...orderValues(order)],
    );
    if (updated.rowCount !== 1) {
      const current = await this.#session.query(
        "select 1 from workorder.orders where company_id = $1 and id = $2 and revision = $3",
        key,
      );
      if (current.rowCount === 0) return false;
      throw WorkOrderApplicationError.numberImmutable();
    }
    await writeParts(this.#session, companyId, order);
    return true;
  }

  async findById(id: { readonly value: string }): Promise<WorkOrder | null> {
    return this.#find("o.id", id.value);
  }

  /** El bloqueo serializa con todo update de la orden: entregas y cierres que borran claves. */
  async findForUpdate(id: { readonly value: string }): Promise<WorkOrder | null> {
    const { companyId } = this.#session.requireScope();
    await this.#session.query(
      "select 1 from workorder.orders where company_id = $1 and id = $2 for no key update",
      [companyId, id.value],
    );
    return this.findById(id);
  }

  async findByNumber(number: { readonly value: number }): Promise<WorkOrder | null> {
    return this.#find("o.number", number.value);
  }

  async list(
    criteria: OrderListCriteria,
    limit: number,
    afterNumber = 0,
  ): Promise<readonly WorkOrder[]> {
    const filter = where(this.#session.requireScope().companyId, criteria);
    const next = filter.values.length;
    return selectOrders(
      this.#session,
      `where ${filter.text} and o.number > $${next + 1} order by o.number limit $${next + 2}`,
      [...filter.values, afterNumber, limit],
    );
  }

  async count(criteria: OrderListCriteria): Promise<number> {
    const filter = where(this.#session.requireScope().companyId, criteria);
    const { rows } = await this.#session.query<{ total: number }>(
      `select count(*)::int as total from workorder.orders o where ${filter.text}`,
      filter.values,
    );
    return rows[0]?.total ?? 0;
  }

  async #find(column: "o.id" | "o.number", value: string | number): Promise<WorkOrder | null> {
    const { companyId } = this.#session.requireScope();
    const [found] = await selectOrders(
      this.#session,
      `where o.company_id = $1 and ${column} = $2`,
      [companyId, value],
    );
    return found ?? null;
  }
}
