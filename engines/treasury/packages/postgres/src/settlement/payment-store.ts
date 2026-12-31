import type {
  Payment,
  PaymentId,
  PaymentInsertion,
  PaymentRepository,
} from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import { PAYMENT_COLUMNS, paymentFromRow, type MovementRow } from "./movement-rows.js";
import { translateMovementInsertError } from "./row-helpers.js";

/** Repositorio de pagos sobre `treasury.payments`; bloquea la fila al buscarla para imputar. */
export class PgPaymentRepository implements PaymentRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(payment: Payment): Promise<PaymentInsertion> {
    const scope = this.#session.requireScope();
    const accountId = payment.accountId === null ? null : payment.accountId.value;
    const inserted = await this.#session
      .query<{ id: string }>(
        `insert into treasury.payments
           (company_id, id, party_id, account_id, method, date, amount_minor, currency_code,
            currency_scale, external_reference, state, idempotency_key)
         values ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12)
         on conflict do nothing
         returning id`,
        [
          scope.companyId,
          payment.id.value,
          payment.partyId,
          accountId,
          payment.method,
          payment.date,
          payment.amount.minorUnits.toString(),
          payment.currency.code,
          payment.currency.scale,
          payment.externalReference,
          payment.state,
          payment.idempotencyKey,
        ],
      )
      .catch((error: unknown) => translateMovementInsertError(accountId, error));
    if ((inserted.rowCount ?? 0) === 1) {
      return { status: "inserted" };
    }

    const existingByKey = await this.#selectByKey(scope.companyId, payment.idempotencyKey);
    if (existingByKey !== null) {
      return { status: "alreadyRecorded", payment: existingByKey };
    }
    const existingById = await this.#selectById(scope.companyId, payment.id.value, false);
    if (existingById !== null) {
      return { status: "idTaken", payment: existingById };
    }
    throw TreasuryPostgresError.invalidRow(
      `payment ${payment.id.value} conflicted without an existing row`,
    );
  }

  async findById(id: PaymentId): Promise<Payment | null> {
    const scope = this.#session.requireScope();
    return this.#selectById(scope.companyId, id.value, true);
  }

  async list(): Promise<readonly Payment[]> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<MovementRow>(
      `select ${PAYMENT_COLUMNS}
         from treasury.payments
        where company_id = $1
        order by created_at asc, id asc`,
      [scope.companyId],
    );
    return rows.map(paymentFromRow);
  }

  async #selectById(companyId: string, id: string, lock: boolean): Promise<Payment | null> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${PAYMENT_COLUMNS}
         from treasury.payments
        where company_id = $1 and id = $2
        ${lock ? "for update" : ""}`,
      [companyId, id],
    );
    const row = rows[0];
    return row === undefined ? null : paymentFromRow(row);
  }

  async #selectByKey(companyId: string, key: string): Promise<Payment | null> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${PAYMENT_COLUMNS}
         from treasury.payments
        where company_id = $1 and idempotency_key = $2`,
      [companyId, key],
    );
    const row = rows[0];
    return row === undefined ? null : paymentFromRow(row);
  }
}
