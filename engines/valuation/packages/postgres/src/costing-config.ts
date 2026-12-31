import type {
  ClosedPeriodRepository,
  CostMethodConfigRepository,
  CostingSettingsRepository,
} from "@pazos-dev/valuation-core";

import { closedPeriodFromRow, methodConfigFromRow } from "./costing-mappers.js";
import {
  currencyFromRow,
  type ClosedPeriodRow,
  type MethodConfigRow,
  type SettingsRow,
} from "./costing-rows.js";
import type { PgTx } from "./pg-transaction.js";

export function createMethodConfigRepository(tx: PgTx): CostMethodConfigRepository {
  return {
    async save(config) {
      await tx.client.query(
        `insert into valuation.method_configs (company_id, id, method, warehouse_id, recorded_at)
         values ($1, $2, $3, $4, $5)
         on conflict (company_id, id) do update
           set method = excluded.method,
               warehouse_id = excluded.warehouse_id,
               recorded_at = excluded.recorded_at`,
        [
          tx.companyId,
          config.id.value,
          config.method,
          config.warehouseId?.value ?? null,
          config.recordedAt.toISOString(),
        ],
      );
    },
    async list() {
      const { rows } = await tx.client.query<MethodConfigRow>(
        `select id, method, warehouse_id, recorded_at
           from valuation.method_configs
          where company_id = $1
          order by recorded_at desc, sequence desc`,
        [tx.companyId],
      );
      return rows.map((row) => methodConfigFromRow(row));
    },
  };
}

export function createCostingSettingsRepository(tx: PgTx): CostingSettingsRepository {
  return {
    async findFunctionalCurrency() {
      const { rows } = await tx.client.query<SettingsRow>(
        `select functional_currency_code, functional_currency_scale
           from valuation.settings
          where company_id = $1`,
        [tx.companyId],
      );
      const row = rows[0];
      if (row === undefined) {
        return null;
      }
      return currencyFromRow(row.functional_currency_code, row.functional_currency_scale);
    },
    async saveFunctionalCurrency(currency) {
      await tx.client.query(
        `insert into valuation.settings
           (company_id, functional_currency_code, functional_currency_scale, updated_at)
         values ($1, $2, $3, now())
         on conflict (company_id) do update
           set functional_currency_code = excluded.functional_currency_code,
               functional_currency_scale = excluded.functional_currency_scale,
               updated_at = now()`,
        [tx.companyId, currency.code, currency.scale],
      );
    },
  };
}

export function createClosedPeriodRepository(tx: PgTx): ClosedPeriodRepository {
  return {
    async save(period) {
      await tx.client.query(
        `insert into valuation.closed_periods (company_id, id, starts_at, ends_at, closed_at)
         values ($1, $2, $3, $4, $5)
         on conflict (company_id, id) do update
           set starts_at = excluded.starts_at,
               ends_at = excluded.ends_at,
               closed_at = excluded.closed_at`,
        [
          tx.companyId,
          period.id.value,
          period.startsAt.toISOString(),
          period.endsAt.toISOString(),
          period.closedAt.toISOString(),
        ],
      );
    },
    async list() {
      const { rows } = await tx.client.query<ClosedPeriodRow>(
        `select id, starts_at, ends_at, closed_at
           from valuation.closed_periods
          where company_id = $1
          order by starts_at asc, id collate "C" asc`,
        [tx.companyId],
      );
      return rows.map((row) => closedPeriodFromRow(row));
    },
  };
}
