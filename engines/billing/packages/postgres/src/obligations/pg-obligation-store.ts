import { Money } from "@pazos-dev/money";
import { PaymentObligation } from "@pazos-dev/billing-core";
import type {
  ObligationFilter,
  ObligationReader,
  ObligationWriter,
  PaymentObligation as PaymentObligationEntity,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeMinorUnits, encodeMinorUnits } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { decodeCurrency } from "../sales/document-codec.js";

interface ObligationRow {
  readonly id: string;
  readonly invoice_id: string | null;
  readonly note_id: string | null;
  readonly direction: string;
  readonly party_id: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly amount_minor: string;
  readonly due_date: string;
  readonly kind: string;
  readonly sequence: number;
}

const OBLIGATION_COLUMNS = `id, invoice_id, note_id, direction, party_id, currency_code,
  currency_scale, amount_minor::text as amount_minor, due_date::text as due_date, kind, sequence`;

/** Repositorio Postgres de obligaciones de pago inmutables creadas al emitir comprobantes. */
export class PgObligationStore implements ObligationReader, ObligationWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insertAll(obligations: readonly PaymentObligationEntity[]): Promise<void> {
    const scope = this.#session.requireScope();
    for (const obligation of obligations) {
      await this.#session.query(
        `insert into billing.payment_obligations
           (company_id, id, invoice_id, note_id, direction, party_id, currency_code,
            currency_scale, amount_minor, due_date, kind, sequence)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12)`,
        [
          scope.companyId,
          obligation.id,
          obligation.invoiceId,
          obligation.noteId,
          obligation.direction,
          obligation.partyId,
          obligation.currency.code,
          obligation.currency.scale,
          encodeMinorUnits(obligation.amount.minorUnits),
          obligation.dueDate,
          obligation.kind,
          obligation.sequence,
        ],
      );
    }
  }

  async findByInvoiceId(invoiceId: string): Promise<readonly PaymentObligationEntity[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<ObligationRow>(
      `select ${OBLIGATION_COLUMNS} from billing.payment_obligations
        where invoice_id = $1
        order by sequence asc`,
      [invoiceId],
    );
    return rows.map(mapObligation);
  }

  async list(
    filter: ObligationFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly PaymentObligationEntity[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${values.length}`);
    }
    if (filter.invoiceId !== undefined) {
      values.push(filter.invoiceId);
      conditions.push(`invoice_id = $${values.length}`);
    }
    if (filter.noteId !== undefined) {
      values.push(filter.noteId);
      conditions.push(`note_id = $${values.length}`);
    }
    if (filter.kind !== undefined) {
      values.push(filter.kind);
      conditions.push(`kind = $${values.length}`);
    }
    if (filter.direction !== undefined) {
      values.push(filter.direction);
      conditions.push(`direction = $${values.length}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<ObligationRow>(
      `select ${OBLIGATION_COLUMNS} from billing.payment_obligations
       ${where}
       order by id asc
       limit $${values.length}`,
      values,
    );
    return rows.map(mapObligation);
  }
}

function mapObligation(row: ObligationRow): PaymentObligationEntity {
  if (row.direction !== "receivable" && row.direction !== "payable") {
    throw BillingPostgresError.invalidStoredValue(
      "payment_obligations.direction",
      "unsupported direction",
    );
  }
  if (row.kind !== "invoice" && row.kind !== "credit-note" && row.kind !== "debit-note") {
    throw BillingPostgresError.invalidStoredValue("payment_obligations.kind", "unsupported kind");
  }
  const currency = decodeCurrency(row.currency_code, row.currency_scale);
  const amount = Money.fromMinorUnits(decodeMinorUnits(row.amount_minor), currency);
  return new PaymentObligation({
    id: row.id,
    invoiceId: row.invoice_id,
    noteId: row.note_id,
    direction: row.direction,
    partyId: row.party_id,
    amount,
    dueDate: row.due_date,
    kind: row.kind,
    sequence: row.sequence,
  });
}
