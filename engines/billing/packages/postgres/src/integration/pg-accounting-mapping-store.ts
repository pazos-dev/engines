import { AccountingMapping } from "@pazos-dev/billing-core";
import type {
  AccountingMappingReader,
  AccountingMappingWriter,
  PostingRole,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";

interface MappingRow {
  readonly ledger_id: string;
  readonly journal_id: string;
}

interface AccountRow {
  readonly role: string;
  readonly account_id: string;
}

/** Repositorio Postgres del mapeo contable por empresa: cabecera y cuentas por rol. */
export class PgAccountingMappingStore implements AccountingMappingReader, AccountingMappingWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async get(): Promise<AccountingMapping | null> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<MappingRow>(
      `select ledger_id, journal_id
         from billing.accounting_mapping
        where company_id = $1`,
      [scope.companyId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const accounts = await this.#session.query<AccountRow>(
      `select role, account_id
         from billing.accounting_mapping_accounts
        where company_id = $1
        order by role asc`,
      [scope.companyId],
    );
    const map: Partial<Record<PostingRole, string>> = {};
    for (const account of accounts.rows) {
      map[decodeRole(account.role)] = account.account_id;
    }
    return new AccountingMapping({
      ledgerId: row.ledger_id,
      journalId: row.journal_id,
      accounts: map,
    });
  }

  async set(mapping: AccountingMapping): Promise<void> {
    const scope = this.#session.requireScope();
    await this.#session.query(
      `insert into billing.accounting_mapping (company_id, ledger_id, journal_id)
       values ($1, $2, $3)
       on conflict (company_id) do update
         set ledger_id = excluded.ledger_id,
             journal_id = excluded.journal_id,
             updated_at = now()`,
      [scope.companyId, mapping.ledgerId, mapping.journalId],
    );
    await this.#session.query(
      "delete from billing.accounting_mapping_accounts where company_id = $1",
      [scope.companyId],
    );
    const entries = Object.entries(mapping.accounts)
      .filter((entry): entry is [PostingRole, string] => entry[1] !== undefined)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    for (const [role, accountId] of entries) {
      await this.#session.query(
        `insert into billing.accounting_mapping_accounts (company_id, role, account_id)
         values ($1, $2, $3)`,
        [scope.companyId, role, accountId],
      );
    }
  }
}

function decodeRole(value: string): PostingRole {
  const roles: readonly string[] = [
    "accounts-receivable",
    "sales-revenue",
    "output-tax",
    "accounts-payable",
    "purchase-cost",
    "input-tax",
  ];
  if (!roles.includes(value)) {
    throw BillingPostgresError.invalidStoredValue("accounting_mapping_accounts.role", value);
  }
  return value as PostingRole;
}
