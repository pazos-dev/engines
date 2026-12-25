import {
  CompanyScope,
  PolicyCommands,
  PolicyCoverage,
  PolicyId,
  Term,
  WarrantyPolicy,
  WarrantyPolicySnapshot,
} from "../../../packages/core/dist/index.js";

import { BENCH_ACTOR_ID, createIds } from "./fixtures.mjs";

export function scopeFor(companyId) {
  return CompanyScope.from({ companyId, actorId: BENCH_ACTOR_ID });
}

/** Ejecuta SQL de siembra/verificacion con app.company_id transaccional y RLS del rol de app. */
export async function withCompanyTx(pool, companyId, work) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createPolicyWithSnapshots(
  store,
  { id, direction = "issued", startsOn = "delivery", trackingModes = ["quantity"] },
) {
  const policies = new PolicyCommands(store, { idGenerator: createIds(`${id}-pid`) });
  await policies.createPolicy({
    id,
    name: "Bench policy",
    description: "Cobertura sintetica",
    direction,
    startsOn,
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Cobertura sintetica",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    active: true,
  });
  for (const tracking of trackingModes) {
    await policies.createPolicySnapshot({ policyId: id, tracking });
  }
  return id;
}

/** Snapshot JSON valido construido con la API publica de dominio, para siembra SQL masiva. */
export function buildSnapshotJson({
  policyId,
  direction = "issued",
  tracking = "quantity",
  startsOn = "delivery",
  term = { length: 12, unit: "month" },
}) {
  const policy = WarrantyPolicy.create({
    id: PolicyId.from(policyId),
    name: "Bench policy",
    description: "Cobertura sintetica",
    direction,
    startsOn,
    term: new Term(term.length, term.unit),
    coverage: new PolicyCoverage({
      description: "Cobertura sintetica",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    }),
    replacementPolicy: "remaining",
    active: true,
  });
  return WarrantyPolicySnapshot.capture(policy, tracking).toJSON();
}

export function warmupCount(configured, workers) {
  if (configured === 0) return 0;
  return Math.max(configured, Math.min(workers, 8));
}
