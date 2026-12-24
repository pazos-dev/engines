import { Money } from "@pazos-dev/money";
import type { SourceUsageTax } from "@pazos-dev/billing-core";
import type {
  CreditAccumulatorSeed,
  CreditAccumulatorStore,
  CreditLineState,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeMinorUnits, encodeMinorUnits } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { decodeUsageTax, encodeUsageTaxes } from "./invoice-codec.js";

interface CreditRow {
  readonly eligible_minor: string;
  readonly credited_minor: string;
  readonly credited_net_minor: string;
  readonly credited_taxes: unknown;
}

function keyOf(invoiceId: string, invoiceLineId: string): string {
  return `${invoiceId}\u0000${invoiceLineId}`;
}

/** Acumulado de credito por linea de factura con lock determinista sobre factura y filas. */
export class PgCreditAccumulatorStore implements CreditAccumulatorStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async lock(seeds: readonly CreditAccumulatorSeed[]): Promise<readonly CreditLineState[]> {
    const scope = this.#session.requireScope();
    const companyId = scope.companyId;
    const unique = new Map<string, CreditAccumulatorSeed>();
    for (const seed of seeds) unique.set(keyOf(seed.invoiceId, seed.invoiceLineId), seed);
    const ordered = [...unique.entries()].toSorted(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const invoiceIds = [...new Set(ordered.map(([, seed]) => seed.invoiceId))].toSorted();
    if (invoiceIds.length > 0) {
      const lockedInvoices = await this.#session.query<{ readonly id: string }>(
        `select id from billing.invoices
          where company_id = $1 and id = any($2::text[])
          order by id asc
          for update`,
        [companyId, invoiceIds],
      );
      if (lockedInvoices.rows.length !== invoiceIds.length) {
        throw BillingPostgresError.invalidRow("credit accumulator source invoice is not visible");
      }
    }
    for (const [, seed] of ordered) {
      await this.#session.query(
        `insert into billing.invoice_line_credit_totals
           (company_id, invoice_id, invoice_line_id, eligible_minor, credited_minor,
            credited_net_minor, credited_taxes)
         values ($1, $2, $3, $4, 0, 0, '[]'::jsonb)
         on conflict (company_id, invoice_id, invoice_line_id) do nothing`,
        [companyId, seed.invoiceId, seed.invoiceLineId, encodeMinorUnits(seed.eligible.minorUnits)],
      );
    }
    const states: CreditLineState[] = [];
    for (const [, seed] of ordered) {
      const { rows } = await this.#session.query<CreditRow>(
        `select eligible_minor::text as eligible_minor,
                credited_minor::text as credited_minor,
                credited_net_minor::text as credited_net_minor,
                credited_taxes
           from billing.invoice_line_credit_totals
          where company_id = $1 and invoice_id = $2 and invoice_line_id = $3
          for update`,
        [companyId, seed.invoiceId, seed.invoiceLineId],
      );
      const row = rows[0];
      if (row === undefined) {
        throw BillingPostgresError.invalidRow(
          `credit accumulator ${keyOf(seed.invoiceId, seed.invoiceLineId)} was not visible after lock`,
        );
      }
      const eligible = Money.fromMinorUnits(decodeMinorUnits(row.eligible_minor), seed.currency);
      if (!eligible.equals(seed.eligible)) {
        throw BillingPostgresError.invalidRow(
          `credit accumulator eligible amount changed for ${seed.invoiceLineId}`,
        );
      }
      const taxes = decodeTaxes(row.credited_taxes);
      states.push(
        Object.freeze({
          invoiceId: seed.invoiceId,
          invoiceLineId: seed.invoiceLineId,
          currency: seed.currency,
          eligible,
          net: Money.fromMinorUnits(decodeMinorUnits(row.credited_net_minor), seed.currency),
          taxes,
          total: Money.fromMinorUnits(decodeMinorUnits(row.credited_minor), seed.currency),
        }),
      );
    }
    return Object.freeze(states);
  }

  async save(states: readonly CreditLineState[]): Promise<void> {
    const scope = this.#session.requireScope();
    const companyId = scope.companyId;
    for (const state of states) {
      const updated = await this.#session.query(
        `update billing.invoice_line_credit_totals
            set credited_minor = $4,
                credited_net_minor = $5,
                credited_taxes = $6::jsonb,
                updated_at = now()
          where company_id = $1 and invoice_id = $2 and invoice_line_id = $3`,
        [
          companyId,
          state.invoiceId,
          state.invoiceLineId,
          encodeMinorUnits(state.total.minorUnits),
          encodeMinorUnits(state.net.minorUnits),
          JSON.stringify(encodeUsageTaxes(state.taxes)),
        ],
      );
      if ((updated.rowCount ?? 0) !== 1) {
        throw BillingPostgresError.invalidRow(
          `credit accumulator ${keyOf(state.invoiceId, state.invoiceLineId)} was not locked for update`,
        );
      }
    }
  }
}

function decodeTaxes(value: unknown): readonly SourceUsageTax[] {
  if (!Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue(
      "invoice_line_credit_totals.credited_taxes",
      "expected an array",
    );
  }
  return Object.freeze(value.map((entry) => decodeUsageTax(entry)));
}
