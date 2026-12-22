import { Money } from "@pazos-dev/money";
import { SourceLineUsage } from "@pazos-dev/billing-core";
import type { SourceLineRef, SourceUsageSeed, SourceUsageStore } from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import {
  decodeDecimal,
  decodeMinorUnits,
  encodeDecimal,
  encodeMinorUnits,
} from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { decodeCurrency } from "../sales/document-codec.js";
import { encodeUsageTaxes, decodeUsageTax, requireSourceType } from "./invoice-codec.js";

interface UsageRow {
  readonly source_type: string;
  readonly source_id: string;
  readonly source_line_id: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly quantity: string;
  readonly line_discount_minor: string;
  readonly global_discount_minor: string;
  readonly net_minor: string;
  readonly tax_usage: unknown;
}

const USAGE_COLUMNS = `source_type, source_id, source_line_id, currency_code, currency_scale,
  quantity::text as quantity, line_discount_minor::text as line_discount_minor,
  global_discount_minor::text as global_discount_minor, net_minor::text as net_minor, tax_usage`;

/** Consumo acumulado por linea de origen con bloqueo de filas en orden determinista. */
export class PgSourceUsageStore implements SourceUsageStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async read(refs: readonly SourceLineRef[]): Promise<readonly SourceLineUsage[]> {
    this.#session.requireScope();
    if (refs.length === 0) return [];
    const values: unknown[] = [];
    const predicates = refs.map((ref) => {
      values.push(ref.sourceType, ref.sourceId, ref.sourceLineId);
      const base = values.length - 2;
      return `(source_type = $${base} and source_id = $${base + 1} and source_line_id = $${base + 2})`;
    });
    const { rows } = await this.#session.query<UsageRow>(
      `select ${USAGE_COLUMNS} from billing.source_line_usage
        where ${predicates.join(" or ")}`,
      values,
    );
    return rows.map(mapUsage);
  }

  async lock(seeds: readonly SourceUsageSeed[]): Promise<readonly SourceLineUsage[]> {
    const scope = this.#session.requireScope();
    const unique = new Map<string, SourceUsageSeed>();
    for (const seed of seeds) unique.set(keyOf(seed), seed);
    const ordered = [...unique.entries()].toSorted(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    for (const [, seed] of ordered) {
      await this.#session.query(
        `insert into billing.source_line_usage
           (company_id, source_type, source_id, source_line_id, currency_code, currency_scale,
            quantity, line_discount_minor, global_discount_minor, net_minor, tax_usage)
         values ($1, $2, $3, $4, $5, $6, 0, 0, 0, 0, '[]'::jsonb)
         on conflict (company_id, source_type, source_id, source_line_id) do nothing`,
        [
          scope.companyId,
          seed.sourceType,
          seed.sourceId,
          seed.sourceLineId,
          seed.currency.code,
          seed.currency.scale,
        ],
      );
    }
    const usages: SourceLineUsage[] = [];
    for (const [, seed] of ordered) {
      const { rows } = await this.#session.query<UsageRow>(
        `select ${USAGE_COLUMNS} from billing.source_line_usage
          where company_id = $1
            and source_type = $2
            and source_id = $3
            and source_line_id = $4
          for update`,
        [scope.companyId, seed.sourceType, seed.sourceId, seed.sourceLineId],
      );
      const row = rows[0];
      if (row === undefined) {
        throw BillingPostgresError.invalidRow(
          `source usage ${keyOf(seed)} was not visible after lock`,
        );
      }
      usages.push(mapUsage(row));
    }
    return usages;
  }

  async save(usages: readonly SourceLineUsage[]): Promise<void> {
    const scope = this.#session.requireScope();
    for (const usage of usages) {
      const updated = await this.#session.query(
        `update billing.source_line_usage
            set currency_code = $5,
                currency_scale = $6,
                quantity = $7::numeric,
                line_discount_minor = $8,
                global_discount_minor = $9,
                net_minor = $10,
                tax_usage = $11::jsonb,
                updated_at = now()
          where company_id = $1
            and source_type = $2
            and source_id = $3
            and source_line_id = $4`,
        [
          scope.companyId,
          usage.sourceType,
          usage.sourceId,
          usage.sourceLineId,
          usage.currency.code,
          usage.currency.scale,
          encodeDecimal(usage.quantity),
          encodeMinorUnits(usage.lineDiscount.minorUnits),
          encodeMinorUnits(usage.globalDiscount.minorUnits),
          encodeMinorUnits(usage.net.minorUnits),
          JSON.stringify(encodeUsageTaxes(usage.taxes)),
        ],
      );
      if ((updated.rowCount ?? 0) !== 1) {
        throw BillingPostgresError.invalidRow(
          `source usage ${keyOf(usage)} was not locked for update`,
        );
      }
    }
  }
}

function mapUsage(row: UsageRow): SourceLineUsage {
  const currency = decodeCurrency(row.currency_code, row.currency_scale);
  const taxes = Array.isArray(row.tax_usage)
    ? row.tax_usage.map((entry) => decodeUsageTax(entry))
    : (() => {
        throw BillingPostgresError.invalidStoredValue(
          "source_line_usage.tax_usage",
          "expected array",
        );
      })();
  return new SourceLineUsage({
    sourceType: requireSourceType(row.source_type),
    sourceId: row.source_id,
    sourceLineId: row.source_line_id,
    currency,
    quantity: decodeDecimal(row.quantity),
    lineDiscount: Money.fromMinorUnits(decodeMinorUnits(row.line_discount_minor), currency),
    globalDiscount: Money.fromMinorUnits(decodeMinorUnits(row.global_discount_minor), currency),
    net: Money.fromMinorUnits(decodeMinorUnits(row.net_minor), currency),
    taxes,
  });
}

function keyOf(ref: SourceLineRef): string {
  return `${ref.sourceType}\u0000${ref.sourceId}\u0000${ref.sourceLineId}`;
}
