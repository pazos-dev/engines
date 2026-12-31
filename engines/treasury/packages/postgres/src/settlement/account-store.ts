import { Account } from "@pazos-dev/treasury-core";
import type { AccountId, AccountInsertion, AccountRepository } from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import { decodeCurrency } from "./row-helpers.js";

interface AccountRow {
  readonly id: string;
  readonly kind: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly state: string;
  readonly accounting_reference: string | null;
}

const COLUMNS = "id, kind, currency_code, currency_scale, state, accounting_reference";

function fromRow(row: AccountRow): Account {
  return new Account({
    id: row.id,
    kind: row.kind,
    currency: decodeCurrency(row.currency_code, row.currency_scale, "accounts.currency"),
    state: row.state,
    accountingReference: row.accounting_reference,
  });
}

/** Repositorio de cuentas sobre `treasury.accounts`; el ambito de empresa vive en RLS. */
export class PgAccountRepository implements AccountRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(account: Account): Promise<AccountInsertion> {
    const scope = this.#session.requireScope();
    const inserted = await this.#session.query<{ id: string }>(
      `insert into treasury.accounts
         (company_id, id, kind, currency_code, currency_scale, state, accounting_reference)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (company_id, id) do nothing
       returning id`,
      [
        scope.companyId,
        account.id.value,
        account.kind,
        account.currency.code,
        account.currency.scale,
        account.state,
        account.accountingReference,
      ],
    );
    if ((inserted.rowCount ?? 0) === 1) {
      return { status: "inserted" };
    }
    const existing = await this.#selectById(scope.companyId, account.id.value);
    if (existing === null) {
      throw TreasuryPostgresError.invalidRow(
        `account ${account.id.value} conflicted without an existing row`,
      );
    }
    return { status: "idTaken", account: existing };
  }

  async findById(id: AccountId): Promise<Account | null> {
    const scope = this.#session.requireScope();
    return this.#selectById(scope.companyId, id.value);
  }

  async update(account: Account): Promise<boolean> {
    const scope = this.#session.requireScope();
    const { rowCount } = await this.#session.query(
      `update treasury.accounts
          set kind = $3,
              currency_code = $4,
              currency_scale = $5,
              state = $6,
              accounting_reference = $7,
              updated_at = clock_timestamp()
        where company_id = $1 and id = $2`,
      [
        scope.companyId,
        account.id.value,
        account.kind,
        account.currency.code,
        account.currency.scale,
        account.state,
        account.accountingReference,
      ],
    );
    return (rowCount ?? 0) === 1;
  }

  async #selectById(companyId: string, id: string): Promise<Account | null> {
    const { rows } = await this.#session.query<AccountRow>(
      `select ${COLUMNS} from treasury.accounts where company_id = $1 and id = $2`,
      [companyId, id],
    );
    const row = rows[0];
    return row === undefined ? null : fromRow(row);
  }
}
