import { Cancellation, CancellationError } from "@pazos-dev/treasury-core";
import type {
  Cancellation as CancellationRecord,
  CancellationInsertion,
  CancellationRepository,
  CancellationTargetKind,
} from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import { decodeDateText, decodeMoney } from "./row-helpers.js";

interface CancellationRow {
  readonly id: string;
  readonly target_kind: string;
  readonly target_id: string;
  readonly reason: string;
  readonly date: string;
  readonly amount_minor: string;
  readonly currency_code: string;
  readonly currency_scale: number;
}

const COLUMNS = `id, target_kind, target_id, reason, date::text as date,
  amount_minor::text as amount_minor, currency_code, currency_scale`;

function fromRow(row: CancellationRow): Cancellation {
  return new Cancellation({
    id: row.id,
    targetKind: row.target_kind,
    targetId: row.target_id,
    reason: row.reason,
    date: decodeDateText(row.date, "cancellations.date"),
    amount: decodeMoney(
      row.amount_minor,
      row.currency_code,
      row.currency_scale,
      "cancellations.amount",
    ),
  });
}

/** Repositorio de anulaciones inversas sobre `treasury.cancellations`. */
export class PgCancellationRepository implements CancellationRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(cancellation: Cancellation): Promise<CancellationInsertion> {
    const scope = this.#session.requireScope();
    const inserted = await this.#session.query<{ id: string }>(
      `insert into treasury.cancellations
         (company_id, id, target_kind, target_id, reason, date, amount_minor, currency_code,
          currency_scale)
       values ($1, $2, $3, $4, $5, $6::date, $7, $8, $9)
       on conflict do nothing
       returning id`,
      [
        scope.companyId,
        cancellation.id.value,
        cancellation.targetKind,
        cancellation.targetId,
        cancellation.reason,
        cancellation.date,
        cancellation.amount.minorUnits.toString(),
        cancellation.amount.currency.code,
        cancellation.amount.currency.scale,
      ],
    );
    if ((inserted.rowCount ?? 0) === 1) {
      return { status: "inserted" };
    }

    const byId = await this.#selectOne("where company_id = $1 and id = $2", [
      scope.companyId,
      cancellation.id.value,
    ]);
    if (byId !== null) {
      return { status: "idTaken", cancellation: byId };
    }
    const byTarget = await this.#selectOne(
      "where company_id = $1 and target_kind = $2 and target_id = $3",
      [scope.companyId, cancellation.targetKind, cancellation.targetId],
    );
    if (byTarget !== null) {
      throw CancellationError.alreadyCancelled(cancellation.targetKind, cancellation.targetId);
    }
    throw TreasuryPostgresError.invalidRow(
      `cancellation ${cancellation.id.value} conflicted without an existing row`,
    );
  }

  async listByTarget(
    targetKind: CancellationTargetKind,
    targetId: string,
  ): Promise<readonly CancellationRecord[]> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<CancellationRow>(
      `select ${COLUMNS}
         from treasury.cancellations
        where company_id = $1 and target_kind = $2 and target_id = $3
        order by created_at asc, id asc`,
      [scope.companyId, targetKind, targetId],
    );
    return rows.map(fromRow);
  }

  async list(): Promise<readonly CancellationRecord[]> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<CancellationRow>(
      `select ${COLUMNS}
         from treasury.cancellations
        where company_id = $1
        order by created_at asc, id asc`,
      [scope.companyId],
    );
    return rows.map(fromRow);
  }

  async #selectOne(where: string, values: readonly unknown[]): Promise<Cancellation | null> {
    const { rows } = await this.#session.query<CancellationRow>(
      `select ${COLUMNS} from treasury.cancellations ${where} limit 1`,
      [...values],
    );
    const row = rows[0];
    return row === undefined ? null : fromRow(row);
  }
}
