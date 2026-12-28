import test from "node:test";
import assert from "node:assert/strict";
import {
  latestLifecycleInstant,
  projectGrantCoverageDto,
} from "../../dist/internal.js";

const grant = {
  id: "grant-projection-1",
  direction: "issued",
  subject: { kind: "quantity", sellableId: "sellable-1", quantity: "5", physicalReferences: [] },
  counterpartyId: "cp-1",
  snapshot: {
    schemaVersion: 1,
    name: "Policy",
    direction: "issued",
    startsOn: "manual",
    term: { length: 1, unit: "month" },
    coverage: { description: "Coverage", inclusions: [], exclusions: [] },
    replacementPolicy: "remaining",
    tracking: "quantity",
  },
  origin: "manual",
  recordedAt: new Date("2026-01-01T00:00:00.000Z"),
  startsAt: new Date("2026-03-01T00:00:00.000Z"),
  endsAt: new Date("2026-04-01T00:00:00.000Z"),
  startsOn: "manual",
  historicalFactVerified: false,
  evidence: [],
};

const lifecycle = { activations: [], dateCorrections: [], cancellation: null };
const at = new Date("2026-03-10T10:00:00.000Z");

test("projected coverage reserves outstanding quantity and does not double count consume", () => {
  const reservation = {
    claimId: "claim-1",
    revision: 1,
    lineId: "1",
    quantity: "5",
    executedBaseline: "0",
    status: "active",
    createdAt: new Date("2026-03-10T09:00:00.000Z"),
  };
  const active = projectGrantCoverageDto(grant, lifecycle, at, [], [reservation], []);
  assert.equal(active.balance.reserved, "5");
  assert.equal(active.balance.available, "0");

  const execution = {
    grantId: grant.id,
    claimId: "claim-1",
    lineId: "1",
    effect: "preserve",
    quantity: "2",
    occurredAt: new Date("2026-03-10T09:30:00.000Z"),
    recordedAt: new Date("2026-03-10T09:30:00.000Z"),
  };
  const partial = projectGrantCoverageDto(grant, lifecycle, at, [], [reservation], [execution]);
  assert.equal(partial.balance.reserved, "3");
  assert.equal(partial.balance.available, "2");

  const terminate = { ...execution, effect: "terminate", quantity: "5" };
  const terminated = projectGrantCoverageDto(grant, lifecycle, at, [], [reservation], [terminate]);
  assert.equal(terminated.balance.reserved, "0");
  assert.equal(terminated.balance.terminated, "5");
  assert.equal(terminated.balance.available, "0");
});

test("latest lifecycle instant includes invoice slices and confirmed executions", () => {
  const slices = [
    {
      factId: "fact-slice",
      quantity: "5",
      occurredAt: new Date("2026-03-01T00:00:00.000Z"),
      recordedAt: new Date("2026-04-01T00:00:00.000Z"),
    },
  ];
  const executions = [
    {
      grantId: grant.id,
      claimId: "claim-1",
      lineId: "1",
      effect: "terminate",
      quantity: "5",
      occurredAt: new Date("2026-05-01T00:00:00.000Z"),
      recordedAt: new Date("2026-05-02T00:00:00.000Z"),
    },
  ];
  assert.equal(
    latestLifecycleInstant(grant, lifecycle, slices, executions).toISOString(),
    "2026-05-02T00:00:00.000Z",
  );
});
