import { FiscalSetting } from "@pazos-dev/billing-core";
import type {
  FiscalDocumentKind,
  FiscalSettingReader,
  FiscalSettingWriter,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";

interface FiscalSettingRow {
  readonly document_kind: string;
  readonly fiscal_required: boolean;
}

/** Repositorio Postgres de la configuracion fiscal por empresa y tipo de documento. */
export class PgFiscalSettingStore implements FiscalSettingReader, FiscalSettingWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async find(documentKind: FiscalDocumentKind): Promise<FiscalSetting | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<FiscalSettingRow>(
      `select document_kind, fiscal_required
         from billing.fiscal_settings
        where document_kind = $1`,
      [documentKind],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return new FiscalSetting({
      documentKind: decodeDocumentKind(row.document_kind),
      fiscalRequired: row.fiscal_required,
    });
  }

  async list(): Promise<readonly FiscalSetting[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<FiscalSettingRow>(
      `select document_kind, fiscal_required
         from billing.fiscal_settings
        order by document_kind asc`,
    );
    return rows.map(
      (row) =>
        new FiscalSetting({
          documentKind: decodeDocumentKind(row.document_kind),
          fiscalRequired: row.fiscal_required,
        }),
    );
  }

  async set(setting: FiscalSetting): Promise<void> {
    const scope = this.#session.requireScope();
    await this.#session.query(
      `insert into billing.fiscal_settings (company_id, document_kind, fiscal_required)
       values ($1, $2, $3)
       on conflict (company_id, document_kind) do update
         set fiscal_required = excluded.fiscal_required,
             updated_at = now()`,
      [scope.companyId, setting.documentKind, setting.fiscalRequired],
    );
  }
}

function decodeDocumentKind(value: string): FiscalDocumentKind {
  const kinds: readonly FiscalDocumentKind[] = [
    "sale-invoice",
    "purchase-invoice",
    "sale-credit-note",
    "sale-debit-note",
    "purchase-credit-note",
    "purchase-debit-note",
  ];
  if (!kinds.includes(value as FiscalDocumentKind)) {
    throw BillingPostgresError.invalidStoredValue("fiscal_settings.document_kind", value);
  }
  return value as FiscalDocumentKind;
}
