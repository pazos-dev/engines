import assert from "node:assert/strict";

import { PgDatabase, PgMembershipExistenceReader, PgSeatUsageQueries } from "../dist/index.js";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  companyIdOf,
  seedCompany,
  seedMembership,
  seedUser,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

integrationTest(
  "countOccupied counts active and suspended memberships and excludes removed and other companies",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const usage = new PgSeatUsageQueries(database);
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const active = await seedUser(pool, { email: "active@example.com" });
      const suspended = await seedUser(pool, { email: "suspended@example.com" });
      const removed = await seedUser(pool, { email: "removed@example.com" });
      const foreign = await seedUser(pool, { email: "foreign@example.com" });

      await seedMembership(pool, { companyId: company.id, userId: active.id, status: "active" });
      await seedMembership(pool, {
        companyId: company.id,
        userId: suspended.id,
        status: "suspended",
      });
      await seedMembership(pool, { companyId: company.id, userId: removed.id, status: "removed" });
      await seedMembership(pool, { companyId: other.id, userId: foreign.id, status: "active" });

      assert.equal(await usage.countOccupied(companyIdOf(company.id)), 2);
      assert.equal(await usage.countOccupied(companyIdOf(other.id)), 1);
      assert.equal(await usage.countOccupied(companyIdOf(uuid())), 0);
    });
  },
);

integrationTest(
  "existsByCompanyAndUser answers existence across statuses without hydrating the membership",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const existence = new PgMembershipExistenceReader(database);
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const active = await seedUser(pool, { email: "active@example.com" });
      const removed = await seedUser(pool, { email: "removed@example.com" });
      const foreign = await seedUser(pool, { email: "foreign@example.com" });

      await seedMembership(pool, { companyId: company.id, userId: active.id, status: "active" });
      await seedMembership(pool, { companyId: company.id, userId: removed.id, status: "removed" });
      await seedMembership(pool, { companyId: other.id, userId: foreign.id, status: "active" });

      assert.equal(
        await existence.existsByCompanyAndUser(companyIdOf(company.id), userIdOf(active.id)),
        true,
      );
      assert.equal(
        await existence.existsByCompanyAndUser(companyIdOf(company.id), userIdOf(removed.id)),
        true,
      );
      assert.equal(
        await existence.existsByCompanyAndUser(companyIdOf(company.id), userIdOf(foreign.id)),
        false,
      );
      assert.equal(
        await existence.existsByCompanyAndUser(companyIdOf(other.id), userIdOf(active.id)),
        false,
      );
    });
  },
);
