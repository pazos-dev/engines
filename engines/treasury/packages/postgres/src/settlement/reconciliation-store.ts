import { Reconciliation, ReconciliationError } from "@pazos-dev/treasury-core";
import type {
  Reconciliation as ReconciliationRecord,
  ReconciliationInsertion,
  ReconciliationRepository,
  ReconciliationTargetKind,
} from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import { decodeDateText } from "./row-helpers.js";

interface ReconciliationRow {
  readonly id: string;
  readonly target_kind: string;
  readonly target_id: string;
  readonly date: string;
  readonly statement_reference: string | null;
}

const COLUMNS = `id, target_kind, target_id, date::text as date, statement_reference`;

function fromRow(row: ReconciliationRow): Reconciliation {
  return new Reconciliation({
    id: row.id,
    targetKind: row.target_kind,
    targetId: row.target_id,
    date: decodeDateText(row.date, "reconciliations.date"),
    statementReference: row.statement_reference,
  });
}

/** Repositorio de conciliacion manual por movimiento sobre `treasury.reconciliations`. */
export class PgReconciliationRepository implements ReconciliationRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(reconciliation: Reconciliation): Promise<ReconciliationInsertion> {
    const scope = this.#session.requireScope();
    const inserted = await this.#session.query<{ id: string }>(
      `insert into treasury.reconciliations
         (company_id, id, target_kind, target_id, date, statement_reference)
       values ($1, $2, $3, $4, $5::date, $6)
       on conflict do nothing
       returning id`,
      [
        scope.companyId,
        reconciliation.id.value,
        reconciliation.targetKind,
        reconciliation.targetId,
        reconciliation.date,
        reconciliation.statementReference,
      ],
    );
    if ((inserted.rowCount ?? 0) === 1) {
      return { status: "inserted" };
    }

    const byId = await this.#selectOne("where company_id = $1 and id = $2", [
      scope.companyId,
      reconciliation.id.value,
    ]);
    if (byId !== null) {
      return { status: "idTaken", reconciliation: byId };
    }
    const byTarget = await this.#selectOne(
      "where company_id = $1 and target_kind = $2 and target_id = $3",
      [scope.companyId, reconciliation.targetKind, reconciliation.targetId],
    );
    if (byTarget !== null) {
      throw ReconciliationError.alreadyReconciled(
        reconciliation.targetKind,
        reconciliation.targetId,
      );
    }
    throw TreasuryPostgresError.invalidRow(
      `reconciliation ${reconciliation.id.value} conflicted without an existing row`,
    );
  }

  async listByTarget(
    targetKind: ReconciliationTargetKind,
    targetId: string,
  ): Promise<readonly ReconciliationRecord[]> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<ReconciliationRow>(
      `select ${COLUMNS}
         from treasury.reconciliations
        where company_id = $1 and target_kind = $2 and target_id = $3
        order by created_at asc, id asc`,
      [scope.companyId, targetKind, targetId],
    );
    return rows.map(fromRow);
  }

  async #selectOne(where: string, values: readonly unknown[]): Promise<Reconciliation | null> {
    const { rows } = await this.#session.query<ReconciliationRow>(
      `select ${COLUMNS} from treasury.reconciliations ${where} limit 1`,
      [...values],
    );
    const row = rows[0];
    return row === undefined ? null : fromRow(row);
  }
}
