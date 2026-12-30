import { createPrng } from "../prng.mjs";
import { buildSnapshotJson, withCompanyTx } from "./pg-fixtures.mjs";

const GRANT_COLUMNS = [
  "company_id",
  "id",
  "direction",
  "subject_kind",
  "sellable_id",
  "unit_id",
  "quantity",
  "physical_references",
  "counterparty_id",
  "snapshot",
  "origin",
  "starts_on",
  "recorded_at",
  "occurred_at",
  "starts_at",
  "ends_at",
  "producer",
  "fact_kind",
  "fact_id",
  "source_document_id",
  "source_line_id",
  "source_unit_id",
  "actor_id",
  "reason",
  "historical_state",
  "historical_fact_verified",
  "replacement_provenance",
];
const GRANT_JSON_COLUMNS = new Set(["physical_references", "snapshot", "replacement_provenance"]);
const BATCH_SIZE = 250;
const STARTS_AT_ISO = "2026-01-15T00:00:00.000Z";
const ENDS_AT_ISO = "2027-01-15T00:00:00.000Z";
const EXPECTED_EXPIRED_ENDS_ISO = "2026-03-15T00:00:00.000Z";
const NARROW_EXPIRING_ENDS_ISO = "2026-09-15T12:00:00.000Z";
const REPLACEMENT_EFFECTIVE_ISO = "2026-02-01T00:00:00.000Z";
const REPLACEMENT_ENDS_ISO = "2027-02-01T00:00:00.000Z";
const RECORDED_AT_ISO = "2026-01-01T00:00:00.000Z";

function countWithRemainder(size, modulus, remainder) {
  if (size <= remainder) return 0;
  return Math.floor((size - 1 - remainder) / modulus) + 1;
}

export function expectedGrantHistoryCounts(size) {
  const invoiceGrants = countWithRemainder(size, 20, 3);
  const deliveryActivations = countWithRemainder(size, 20, 4);
  const completionActivations = countWithRemainder(size, 100, 4);
  return {
    activations: invoiceGrants + deliveryActivations + completionActivations,
    invoiceSlices: invoiceGrants * 2,
    cancellations: countWithRemainder(size, 100, 11),
    replacementGrants: countWithRemainder(size, 100, 8),
  };
}

export function narrowExpiringWindowCount(size) {
  return countWithRemainder(size, 1000, 999);
}

async function insertRows(client, table, columns, rows) {
  const params = [];
  const tuples = [];
  for (const row of rows) {
    const parts = row.map((value, index) => {
      params.push(value);
      const placeholder = `$${String(params.length)}`;
      return GRANT_JSON_COLUMNS.has(columns[index]) ? `${placeholder}::jsonb` : placeholder;
    });
    tuples.push(`(${parts.join(", ")})`);
  }
  await client.query(
    `insert into ${table} (${columns.join(", ")}) values ${tuples.join(", ")}`,
    params,
  );
}

function grantId(index) {
  return `q-${String(index).padStart(7, "0")}`;
}

export async function seedQueryDataset({ pool, companyId, size, seed, histories = false }) {
  const prng = createPrng(seed);
  const snapshots = {
    issued: {
      quantity: JSON.stringify(
        buildSnapshotJson({
          policyId: "q-pol-issued",
          direction: "issued",
          tracking: "quantity",
        }),
      ),
      unit: JSON.stringify(
        buildSnapshotJson({
          policyId: "q-pol-issued",
          direction: "issued",
          tracking: "unit",
        }),
      ),
    },
    received: {
      quantity: JSON.stringify(
        buildSnapshotJson({
          policyId: "q-pol-received",
          direction: "received",
          tracking: "quantity",
        }),
      ),
      unit: JSON.stringify(
        buildSnapshotJson({
          policyId: "q-pol-received",
          direction: "received",
          tracking: "unit",
        }),
      ),
    },
  };

  await withCompanyTx(pool, companyId, async (client) => {
    for (let start = 0; start < size; start += BATCH_SIZE) {
      const end = Math.min(size, start + BATCH_SIZE);
      const rows = [];
      const replacementRows = [];
      for (let index = start; index < end; index += 1) {
        const kind = index % 5 === 0 ? "unit" : "quantity";
        const direction = index % 7 === 0 ? "received" : "issued";
        const unitId = kind === "unit" ? `unit-${String(index)}` : null;
        let quantity = "1";
        if (kind === "quantity") {
          quantity =
            prng.int(0, 3) === 0 ? `${String(prng.int(1, 9))}.50` : String(prng.int(1, 50));
        }
        const pending = index % 10 === 0;
        const manual = index % 3 === 0;
        const replacement = histories && index % 100 === 8;
        let startsOn = "delivery";
        let startsAt = pending ? null : STARTS_AT_ISO;
        let endsAt = pending ? null : ENDS_AT_ISO;
        if (histories) {
          if (index % 20 === 3) {
            // Garantias con factura parcial: dos slices 4+6 sobre una cantidad de 10.
            startsOn = "invoice";
            startsAt = null;
            endsAt = null;
            quantity = "10";
          } else if (index % 20 === 7) {
            endsAt = EXPECTED_EXPIRED_ENDS_ISO;
          } else if (index % 1000 === 999) {
            endsAt = NARROW_EXPIRING_ENDS_ISO;
          }
        }
        const origin = replacement ? "replacement" : manual ? "manual" : "billing";
        const sourceUnit = kind === "unit" && !manual && !replacement ? unitId : null;
        const row = [
          companyId,
          grantId(index),
          direction,
          kind,
          `sellable-${String(index % 100)}`,
          unitId,
          quantity,
          "[]",
          `party-${String(index % 5000)}`,
          snapshots[direction][kind],
          origin,
          startsOn,
          RECORDED_AT_ISO,
          startsAt,
          startsAt,
          endsAt,
          manual || replacement ? null : "billing",
          manual || replacement ? null : "product-delivery",
          manual || replacement ? null : `q-fact-${String(index)}`,
          manual || replacement ? null : `q-doc-${String(index)}`,
          manual || replacement ? null : "l1",
          sourceUnit,
          manual || replacement ? "bench-seed" : null,
          manual || replacement ? "bench seed manual" : null,
          null,
          false,
          null,
        ];
        if (replacement) {
          row[13] = REPLACEMENT_EFFECTIVE_ISO;
          row[14] = REPLACEMENT_EFFECTIVE_ISO;
          row[15] = REPLACEMENT_ENDS_ISO;
          row[row.length - 1] = JSON.stringify({
            previousGrantId: grantId(index - 1),
            claimId: `rc-${String(index).padStart(7, "0")}`,
            resolutionRevision: 1,
            lineId: "replacement",
            executionId: `q-exec-repl-${String(index)}`,
            transferId: `q-transfer-${String(index)}`,
            effectiveAt: REPLACEMENT_EFFECTIVE_ISO,
            reference: {
              source: "host",
              resourceType: "replacement-delivery",
              resourceId: `q-rd-${String(index)}`,
            },
          });
          replacementRows.push(row);
        } else {
          rows.push(row);
        }
      }
      if (rows.length > 0) {
        await insertRows(client, "warranty.grants", GRANT_COLUMNS, rows);
      }
      if (replacementRows.length > 0) {
        await insertRows(client, "warranty.grants", GRANT_COLUMNS, replacementRows);
      }
    }
    if (histories) {
      await seedGrantHistories(client, companyId);
    }
  });

  const sampleIndex = size > 1 ? 1 : 0;
  const unitIndex = size > 5 ? 5 : 0;
  return {
    sampleGrantId: grantId(sampleIndex),
    unitId: `unit-${String(unitIndex)}`,
    targetParty: `party-${String(Math.min(7, Math.max(0, size - 1)))}`,
    historyCounts: histories ? expectedGrantHistoryCounts(size) : null,
  };
}

async function seedGrantHistories(client, companyId) {
  await client.query(
    `insert into warranty.grant_invoice_slices
       (company_id, grant_id, fact_id, source_document_id, source_line_id, quantity, unit_id,
        occurred_at, recorded_at)
     select $1,
            g.id,
            'q-slice-' || idx || case s.n when 0 then '-a' else '-b' end,
            'q-doc-inv-' || idx,
            'l' || (s.n + 1)::text,
            case s.n when 0 then '4' else '6' end,
            null,
            case s.n when 0 then timestamptz '2026-05-01T00:00:00.000Z'
                       else timestamptz '2026-05-20T00:00:00.000Z' end,
            case s.n when 0 then timestamptz '2026-05-01T00:00:00.000Z'
                       else timestamptz '2026-05-20T00:00:00.000Z' end
       from (select id, substring(id from 3)::int as idx from warranty.grants) g
      cross join generate_series(0, 1) as s(n)
      where mod(g.idx, 20) = 3`,
    [companyId],
  );
  await client.query(
    `insert into warranty.grant_activations
       (company_id, id, grant_id, trigger_kind, starts_at, pending_reason, fact_key, actor_id,
        reason, recorded_at)
     select $1,
            'q-act-inv-' || idx,
            g.id,
            'invoice',
            timestamptz '2026-05-01T00:00:00.000Z',
            null,
            'invoice:q-slice-' || idx || '-a',
            null,
            null,
            timestamptz '2026-05-01T00:00:00.000Z'
       from (select id, substring(id from 3)::int as idx from warranty.grants) g
      where mod(g.idx, 20) = 3`,
    [companyId],
  );
  await client.query(
    `insert into warranty.grant_activations
       (company_id, id, grant_id, trigger_kind, starts_at, pending_reason, fact_key, actor_id,
        reason, recorded_at)
     select $1,
            'q-act-del-' || idx,
            g.id,
            'delivery',
            timestamptz '2026-01-15T00:00:00.000Z',
            null,
            'delivery:q-fact-del-' || idx,
            null,
            null,
            timestamptz '2026-01-16T00:00:00.000Z'
       from (select id, substring(id from 3)::int as idx from warranty.grants) g
      where mod(g.idx, 20) = 4`,
    [companyId],
  );
  await client.query(
    `insert into warranty.grant_activations
       (company_id, id, grant_id, trigger_kind, starts_at, pending_reason, fact_key, actor_id,
        reason, recorded_at)
     select $1,
            'q-act-manual-' || idx,
            g.id,
            'manual',
            timestamptz '2026-01-20T00:00:00.000Z',
            null,
            'manual-act:q-fact-del-' || idx,
            'bench-seed',
            'bench activation completion',
            timestamptz '2026-01-20T00:00:00.000Z'
       from (select id, substring(id from 3)::int as idx from warranty.grants) g
      where mod(g.idx, 100) = 4`,
    [companyId],
  );
  await client.query(
    `insert into warranty.grant_cancellations
       (company_id, id, grant_id, actor_id, reason, fact_key, recorded_at)
     select $1,
            'q-cancel-' || idx,
            g.id,
            'bench-seed',
            'bench seeded cancellation',
            'cancel:q-' || idx,
            timestamptz '2026-02-01T00:00:00.000Z'
       from (select id, substring(id from 3)::int as idx from warranty.grants) g
      where mod(g.idx, 100) = 11`,
    [companyId],
  );
}
