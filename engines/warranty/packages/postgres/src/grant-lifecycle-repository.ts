import {
  GrantApplicationError,
  type GrantActivationFact,
  type GrantCancellation,
  type GrantDateCorrection,
  type GrantId,
  type GrantLifecycle,
  type GrantLifecycleRepository,
} from "@pazos-dev/warranty-core";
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
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           on conflict (company_id, grant_id) do nothing`,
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
        return (inserted.rowCount ?? 0) === 1 ? "created" : "existing";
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
