/** Ingresos, numeracion e historial. */
import { Intake, OrderNumber } from "@pazos-dev/workorder-core";
import type {
  CustomerDto,
  HistoryEntry,
  HistoryRepository,
  HistorySubject,
  IntakeId,
  IntakeRepository,
  OrderNumberSequence,
} from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { encodeInstant, epochMs } from "./values.js";

export class PgIntakeRepository implements IntakeRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(intake: Intake): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.intakes (company_id, id, customer, received_at, received_by)
       values ($1, $2, $3, $4, $5) on conflict (company_id, id) do nothing`,
      [
        companyId,
        intake.id.value,
        JSON.stringify(intake.customer),
        encodeInstant(intake.receivedAt),
        intake.receivedBy,
      ],
    );
    return inserted.rowCount === 1;
  }

  async findById(id: IntakeId): Promise<Intake | null> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<{
      customer: CustomerDto;
      received_ms: string;
      received_by: string;
    }>(
      `select customer, ${epochMs("received_at")} as received_ms, received_by
         from workorder.intakes where company_id = $1 and id = $2`,
      [companyId, id.value],
    );
    const [row] = rows;
    if (row === undefined) return null;
    return Intake.create({
      id: id.value,
      customer: row.customer,
      receivedAt: new Date(Number(row.received_ms)),
      receivedBy: row.received_by,
    });
  }
}

/** La fila del contador queda bloqueada hasta el fin de la transaccion (S29, R6). */
export class PgNumberSequence implements OrderNumberSequence {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async next(): Promise<OrderNumber> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<{ last_number: string }>(
      `insert into workorder.order_counters as counter (company_id, last_number) values ($1, 1000)
       on conflict (company_id) do update set last_number = counter.last_number + 1
       returning last_number`,
      [companyId],
    );
    return new OrderNumber(Number(rows[0]?.last_number));
  }
}

export class PgHistoryRepository implements HistoryRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async append(entry: HistoryEntry): Promise<void> {
    const { companyId } = this.#session.requireScope();
    await this.#session.query(
      `insert into workorder.history
         (company_id, subject_kind, subject_id, operation, revision, actor_id, at, details)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        companyId,
        entry.subject.kind,
        entry.subject.id,
        entry.operation,
        entry.revision,
        entry.actorId,
        encodeInstant(entry.at),
        JSON.stringify(entry.details),
      ],
    );
  }

  async list(subject: HistorySubject): Promise<readonly HistoryEntry[]> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<{
      operation: string;
      revision: number;
      actor_id: string;
      at_ms: string;
      details: Record<string, unknown>;
    }>(
      `select operation, revision, actor_id, ${epochMs("at")} as at_ms, details
         from workorder.history
        where company_id = $1 and subject_kind = $2 and subject_id = $3
        order by seq`,
      [companyId, subject.kind, subject.id],
    );
    return rows.map((row) =>
      Object.freeze({
        subject: { kind: subject.kind, id: subject.id },
        operation: row.operation,
        revision: row.revision,
        actorId: row.actor_id,
        at: new Date(Number(row.at_ms)).toISOString(),
        details: row.details,
      }),
    );
  }
}
