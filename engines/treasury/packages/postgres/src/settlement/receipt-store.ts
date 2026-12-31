import type {
  Receipt,
  ReceiptId,
  ReceiptInsertion,
  ReceiptRepository,
} from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import { RECEIPT_COLUMNS, receiptFromRow, type MovementRow } from "./movement-rows.js";
import { translateMovementInsertError } from "./row-helpers.js";

/** Repositorio de cobros sobre `treasury.receipts`; bloquea la fila al buscarla para imputar. */
export class PgReceiptRepository implements ReceiptRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(receipt: Receipt): Promise<ReceiptInsertion> {
    const scope = this.#session.requireScope();
    const accountId = receipt.accountId === null ? null : receipt.accountId.value;
    const inserted = await this.#session
      .query<{ id: string }>(
        `insert into treasury.receipts
           (company_id, id, party_id, account_id, method, date, amount_minor, currency_code,
            currency_scale, external_reference, state, idempotency_key)
         values ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12)
         on conflict do nothing
         returning id`,
        [
          scope.companyId,
          receipt.id.value,
          receipt.partyId,
          accountId,
          receipt.method,
          receipt.date,
          receipt.amount.minorUnits.toString(),
          receipt.currency.code,
          receipt.currency.scale,
          receipt.externalReference,
          receipt.state,
          receipt.idempotencyKey,
        ],
      )
      .catch((error: unknown) => translateMovementInsertError(accountId, error));
    if ((inserted.rowCount ?? 0) === 1) {
      return { status: "inserted" };
    }

    const existingByKey = await this.#selectByKey(scope.companyId, receipt.idempotencyKey);
    if (existingByKey !== null) {
      return { status: "alreadyRecorded", receipt: existingByKey };
    }
    const existingById = await this.#selectById(scope.companyId, receipt.id.value, false);
    if (existingById !== null) {
      return { status: "idTaken", receipt: existingById };
    }
    throw TreasuryPostgresError.invalidRow(
      `receipt ${receipt.id.value} conflicted without an existing row`,
    );
  }

  async findById(id: ReceiptId): Promise<Receipt | null> {
    const scope = this.#session.requireScope();
    return this.#selectById(scope.companyId, id.value, true);
  }

  async list(): Promise<readonly Receipt[]> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<MovementRow>(
      `select ${RECEIPT_COLUMNS}
         from treasury.receipts
        where company_id = $1
        order by created_at asc, id asc`,
      [scope.companyId],
    );
    return rows.map(receiptFromRow);
  }

  async #selectById(companyId: string, id: string, lock: boolean): Promise<Receipt | null> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${RECEIPT_COLUMNS}
         from treasury.receipts
        where company_id = $1 and id = $2
        ${lock ? "for update" : ""}`,
      [companyId, id],
    );
    const row = rows[0];
    return row === undefined ? null : receiptFromRow(row);
  }

  async #selectByKey(companyId: string, key: string): Promise<Receipt | null> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${RECEIPT_COLUMNS}
         from treasury.receipts
        where company_id = $1 and idempotency_key = $2`,
      [companyId, key],
    );
    const row = rows[0];
    return row === undefined ? null : receiptFromRow(row);
  }
}
