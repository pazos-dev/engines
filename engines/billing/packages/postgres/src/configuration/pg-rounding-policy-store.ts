import {
  RoundingPolicy,
  RoundingPolicySetting,
  type RoundingPolicyStore,
  type TaxTiming,
} from "@pazos-dev/billing-core";
import type { RoundingMode } from "@pazos-dev/money";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";

interface RoundingPolicyRow {
  readonly document_type: string;
  readonly rounding_mode: string;
  readonly tax_timing: string;
}

/** Politica de redondeo por empresa y tipo de documento sobre `billing.rounding_policies`. */
export class PgRoundingPolicyStore implements RoundingPolicyStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async set(setting: RoundingPolicySetting): Promise<void> {
    const scope = this.#session.requireScope();
    const validated = new RoundingPolicySetting(setting.documentType, setting.policy);
    await this.#session.query(
      `insert into billing.rounding_policies
         (company_id, document_type, rounding_mode, tax_timing, updated_at)
       values ($1, $2, $3, $4, now())
       on conflict (company_id, document_type) do update
         set rounding_mode = excluded.rounding_mode,
             tax_timing = excluded.tax_timing,
             updated_at = now()`,
      [scope.companyId, validated.documentType, validated.policy.mode, validated.policy.taxTiming],
    );
  }

  async find(documentType: string): Promise<RoundingPolicySetting | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<RoundingPolicyRow>(
      `select document_type, rounding_mode, tax_timing
         from billing.rounding_policies
        where document_type = $1`,
      [documentType],
    );
    const row = rows[0];
    return row === undefined ? null : mapSetting(row);
  }

  async list(): Promise<readonly RoundingPolicySetting[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<RoundingPolicyRow>(
      `select document_type, rounding_mode, tax_timing
         from billing.rounding_policies
        order by document_type asc`,
    );
    return rows.map(mapSetting);
  }
}

function mapSetting(row: RoundingPolicyRow): RoundingPolicySetting {
  if (
    row.rounding_mode !== "HALF_UP" &&
    row.rounding_mode !== "HALF_EVEN" &&
    row.rounding_mode !== "DOWN"
  ) {
    throw BillingPostgresError.invalidRow(`unexpected rounding mode ${row.rounding_mode}`);
  }
  if (row.tax_timing !== "per-line" && row.tax_timing !== "per-tax") {
    throw BillingPostgresError.invalidRow(`unexpected tax timing ${row.tax_timing}`);
  }
  const mode: RoundingMode = row.rounding_mode;
  const taxTiming: TaxTiming = row.tax_timing;
  return new RoundingPolicySetting(row.document_type, new RoundingPolicy({ mode, taxTiming }));
}
