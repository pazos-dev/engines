import { pgActivateGrants } from "./pg-activate-grants.mjs";
import { pgInboxConsume } from "./pg-inbox-consume.mjs";
import { pgOutboxProtocol } from "./pg-outbox-protocol.mjs";
import { pgQueries } from "./pg-queries.mjs";
import { pgRegisterGrants } from "./pg-register-grants.mjs";

export const SCENARIOS = Object.freeze([
  pgRegisterGrants,
  pgActivateGrants,
  pgQueries,
  pgInboxConsume,
  pgOutboxProtocol,
]);

export function scenarioByName(name) {
  return SCENARIOS.find((scenario) => scenario.name === name) ?? null;
}
