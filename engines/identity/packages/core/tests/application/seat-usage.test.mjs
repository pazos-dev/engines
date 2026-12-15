import assert from "node:assert/strict";
import test from "node:test";

import { CompanyId, readCompanySeats, requireAvailableSeat } from "../../dist/index.js";

const COMPANY = new CompanyId("company-1");
const NOW = new Date("2026-05-01T12:00:00.000Z");

test("readCompanySeats reads the limit and both COUNT ports without hydrating memberships", async () => {
  const journal = [];
  const seats = {
    async maxUsers(companyId) {
      journal.push(`seat-limit.maxUsers:${companyId.value}`);
      return 5;
    },
  };
  const usage = {
    async countOccupied(companyId) {
      journal.push(`seat-usage.countOccupied:${companyId.value}`);
      return 2;
    },
    async listByCompany() {
      throw new Error("readCompanySeats must not hydrate the membership collection");
    },
    async findByCompanyAndUser() {
      throw new Error("readCompanySeats must not hydrate memberships");
    },
  };
  const invitations = {
    async countPendingByCompany(companyId, now) {
      journal.push(`invitation.countPendingByCompany:${companyId.value}@${now.toISOString()}`);
      return 1;
    },
  };

  const usageResult = await readCompanySeats(seats, usage, invitations, COMPANY, NOW);

  assert.deepEqual(journal, [
    "seat-limit.maxUsers:company-1",
    "seat-usage.countOccupied:company-1",
    "invitation.countPendingByCompany:company-1@2026-05-01T12:00:00.000Z",
  ]);
  assert.deepEqual(usageResult, { maxUsers: 5, occupied: 3 });
  assert.equal("memberships" in usageResult, false, "the read does not carry hydrated entities");
});

test("readCompanySeats keeps the seat boundary equal to active plus suspended plus pending", async () => {
  const seats = {
    async maxUsers() {
      return 3;
    },
  };
  // 2 ocupadas (una activa y una suspendida) + 1 invitacion pendiente = 3, exactamente el limite.
  const usage = {
    async countOccupied() {
      return 2;
    },
  };
  const invitations = {
    async countPendingByCompany() {
      return 1;
    },
  };

  const full = await readCompanySeats(seats, usage, invitations, COMPANY, NOW);

  assert.equal(full.occupied, 3);
  assert.throws(
    () => requireAvailableSeat(full),
    (error) => error.name === "SeatLimitReachedError",
  );

  const roomForOne = await readCompanySeats(
    {
      async maxUsers() {
        return 4;
      },
    },
    usage,
    invitations,
    COMPANY,
    NOW,
  );

  assert.equal(roomForOne.occupied, 3);
  assert.doesNotThrow(() => requireAvailableSeat(roomForOne));
});
