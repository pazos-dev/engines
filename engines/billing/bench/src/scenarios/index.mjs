import { coreCalculation } from "./core-calculation.mjs";
import { coreObligationsPosting } from "./core-obligations-posting.mjs";
import { pgIdempotencyReplay } from "./pg-idempotency-replay.mjs";
import { pgIssueSeries } from "./pg-issue-series.mjs";
import { pgOutboxClaim } from "./pg-outbox-claim.mjs";
import { pgQueries } from "./pg-queries.mjs";
import { pgSourceConsumption } from "./pg-source-consumption.mjs";
import { pgStressMixed } from "./pg-stress-mixed.mjs";

export const SCENARIOS = Object.freeze([
  coreCalculation,
  coreObligationsPosting,
  pgIssueSeries,
  pgSourceConsumption,
  pgOutboxClaim,
  pgQueries,
  pgIdempotencyReplay,
  pgStressMixed,
]);

export function scenarioByName(name) {
  return SCENARIOS.find((scenario) => scenario.name === name) ?? null;
}
