import {
  GrantApplicationError,
  type GrantActivationFact,
  type GrantCancellation,
  type GrantDateCorrection,
  Quantity,
  UnitId,
  type GrantId,
  type GrantInvoiceSliceFact,
  type GrantLifecycle,
  type GrantLifecycleRepository,
} from "@pazos-dev/warranty-core/internal";
import type { PoolClient } from "pg";

import type { PgSession } from "./pg-session.js";
import {
  activationFromRow,
  cancellationFromRow,
  correctionFromRow,
  type GrantActivationRow,
  type GrantCancellationRow,
  type GrantDateCorrectionRow,
} from "./grant-lifecycle-rows.js";

const ACTIVATION_COLUMNS =
  "id, grant_id, trigger_kind, starts_at, pending_reason, fact_key, actor_id, reason, recorded_at";
const CORRECTION_COLUMNS =
  "id, grant_id, previous_starts_at, previous_ends_at, new_starts_at, new_ends_at, actor_id, " +
  "reason, fact_key, recorded_at";
const CANCELLATION_COLUMNS = "id, grant_id, actor_id, reason, fact_key, recorded_at";

interface InvoiceSliceRow {
  readonly grant_id: string;
  readonly fact_id: string;
  readonly source_document_id: string;
  readonly source_line_id: string | null;
  readonly quantity: string | null;
  readonly unit_id: string | null;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
}

export function createGrantLifecycleRepository(
  session: PgSession,
  companyId: string,
): GrantLifecycleRepository {
  return {
    async load(grantId) {
      return session.withCompany(async (client) => loadLifecycle(client, grantId));
    },
    async loadForUpdate(grantId) {
      return session.withCompany(async (client) => {
        const locked = await client.query(
          "select 1 from warranty.grants where id = $1 for update",
          [grantId.value],
        );
        if ((locked.rowCount ?? 0) === 0) {
          throw GrantApplicationError.grantNotFound(grantId.value);
        }
        return loadLifecycle(client, grantId);
      });
    },
    async insertActivation(fact: GrantActivationFact) {
      return session.withCompany(async (client) => {
        const inserted = await client.query(
          `insert into warranty.grant_activations
             (company_id, id, grant_id, trigger_kind, starts_at, pending_reason, fact_key,
              actor_id, reason, recorded_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            companyId,
            fact.id,
            fact.grantId.value,
            fact.trigger,
            fact.startsAt?.toISOString() ?? null,
            fact.pendingReason ?? null,
            fact.factKey,
            fact.actorId ?? null,
            fact.reason ?? null,
            fact.recordedAt.toISOString(),
          ],
        );
        void inserted;
        return "created" as const;
      });
    },
    async insertDateCorrection(correction: GrantDateCorrection) {
      await session.withCompany(async (client) => {
        await client.query(
          `insert into warranty.grant_date_corrections
             (company_id, id, grant_id, previous_starts_at, previous_ends_at, new_starts_at,
              new_ends_at, actor_id, reason, fact_key, recorded_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            companyId,
            correction.id,
            correction.grantId.value,
            correction.previousStartsAt?.toISOString() ?? null,
            correction.previousEndsAt?.toISOString() ?? null,
            correction.newStartsAt.toISOString(),
            correction.newEndsAt.toISOString(),
            correction.actorId,
            correction.reason,
            correction.factKey,
            correction.recordedAt.toISOString(),
          ],
        );
      });
    },
    async insertCancellation(cancellation: GrantCancellation) {
      return session.withCompany(async (client) => {
        const inserted = await client.query(
          `insert into warranty.grant_cancellations
             (company_id, id, grant_id, actor_id, reason, fact_key, recorded_at)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (company_id, grant_id) do nothing`,
          [
            companyId,
            cancellation.id,
            cancellation.grantId.value,
            cancellation.actorId,
            cancellation.reason,
            cancellation.factKey,
            cancellation.recordedAt.toISOString(),
          ],
        );
        return (inserted.rowCount ?? 0) === 1 ? "created" : "existing";
      });
    },
    async listInvoiceSlices(grantId) {
      return session.withCompany(async (client) => {
        const result = await client.query<InvoiceSliceRow>(
          `select grant_id, fact_id, source_document_id, source_line_id, quantity, unit_id,
                  occurred_at, recorded_at
             from warranty.grant_invoice_slices
            where grant_id = $1
            order by recorded_at asc, fact_id collate "C" asc`,
          [grantId.value],
        );
        return result.rows.map((row): GrantInvoiceSliceFact => ({
          grantId,
          factId: row.fact_id,
          sourceDocumentId: row.source_document_id,
          ...(row.source_line_id !== null ? { sourceLineId: row.source_line_id } : {}),
          ...(row.quantity !== null ? { quantity: Quantity.fromDecimal(row.quantity) } : {}),
          ...(row.unit_id !== null ? { unitId: UnitId.from(row.unit_id) } : {}),
          occurredAt: new Date(row.occurred_at),
          recordedAt: new Date(row.recorded_at),
        }));
      });
    },
    async insertInvoiceSlice(slice) {
      return session.withCompany(async (client) => {
        const inserted = await client.query(
          `insert into warranty.grant_invoice_slices
             (company_id, grant_id, fact_id, source_document_id, source_line_id, quantity, unit_id,
              occurred_at, recorded_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           on conflict (company_id, grant_id, fact_id) do nothing`,
          [
            companyId,
            slice.grantId.value,
            slice.factId,
            slice.sourceDocumentId,
            slice.sourceLineId ?? null,
            slice.quantity?.toDecimal() ?? null,
            slice.unitId?.value ?? null,
            slice.occurredAt.toISOString(),
            slice.recordedAt.toISOString(),
          ],
        );
        return (inserted.rowCount ?? 0) === 1 ? "created" : "existing";
      });
    },
  };
}

async function loadLifecycle(client: PoolClient, grantId: GrantId): Promise<GrantLifecycle> {
  const activations = await client.query<GrantActivationRow>(
    `select ${ACTIVATION_COLUMNS} from warranty.grant_activations
      where grant_id = $1
      order by recorded_at asc, id collate "C" asc`,
    [grantId.value],
  );
  const corrections = await client.query<GrantDateCorrectionRow>(
    `select ${CORRECTION_COLUMNS} from warranty.grant_date_corrections
      where grant_id = $1
      order by recorded_at asc, id collate "C" asc`,
    [grantId.value],
  );
  const cancellations = await client.query<GrantCancellationRow>(
    `select ${CANCELLATION_COLUMNS} from warranty.grant_cancellations
      where grant_id = $1
      limit 1`,
    [grantId.value],
  );
  const cancellationRow = cancellations.rows[0];
  return {
    activations: activations.rows.map(activationFromRow),
    dateCorrections: corrections.rows.map(correctionFromRow),
    cancellation: cancellationRow === undefined ? null : cancellationFromRow(cancellationRow),
  };
}
