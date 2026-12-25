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
];
const GRANT_JSON_COLUMNS = new Set(["physical_references", "snapshot"]);
const BATCH_SIZE = 250;
const STARTS_AT_ISO = "2026-01-15T00:00:00.000Z";
const ENDS_AT_ISO = "2027-01-15T00:00:00.000Z";
const RECORDED_AT_ISO = "2026-01-01T00:00:00.000Z";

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

export async function seedQueryDataset({ pool, companyId, size, seed }) {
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
        const startsAt = pending ? null : STARTS_AT_ISO;
        const endsAt = pending ? null : ENDS_AT_ISO;
        const manual = index % 3 === 0;
        const origin = manual ? "manual" : "billing";
        const sourceUnit = kind === "unit" && !manual ? unitId : null;
        rows.push([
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
          "delivery",
          RECORDED_AT_ISO,
          startsAt,
          startsAt,
          endsAt,
          manual ? null : "billing",
          manual ? null : "product-delivery",
          manual ? null : `q-fact-${String(index)}`,
          manual ? null : `q-doc-${String(index)}`,
          manual ? null : "l1",
          sourceUnit,
          manual ? "bench-seed" : null,
          manual ? "bench seed manual" : null,
          null,
          false,
        ]);
      }
      await insertRows(client, "warranty.grants", GRANT_COLUMNS, rows);
    }
  });

  const sampleIndex = size > 1 ? 1 : 0;
  const unitIndex = size > 5 ? 5 : 0;
  return {
    sampleGrantId: grantId(sampleIndex),
    unitId: `unit-${String(unitIndex)}`,
    targetParty: `party-${String(Math.min(7, Math.max(0, size - 1)))}`,
  };
}
