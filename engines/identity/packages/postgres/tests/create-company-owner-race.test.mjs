import assert from "node:assert/strict";

import { CreateCompany, RoleId, SuspendUser } from "@pazos-dev/identity-core";

import { adapterOf, seatLimitReader } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import { T0, countRows, fixedClock, seedUser } from "./helpers/identity.mjs";

const TEMPLATE = [{ name: "Owner", isOwner: true }, { name: "Member" }];

function creating(adapter, ownerUserId) {
  return CreateCompany.execute(
    adapter.companies,
    adapter.memberships,
    adapter.roles,
    adapter.users,
    adapter.companyWork,
    adapter.ids,
    fixedClock(T0),
    {
      name: `Company ${ownerUserId.slice(0, 8)}`,
      slug: `company-${ownerUserId.slice(0, 8)}`,
      ownerUserId,
      roles: TEMPLATE,
    },
    seatLimitReader(5),
  );
}

integrationTest(
  "createCompany and suspendUser on the same owner serialize so no company is left with a suspended owner",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      let createdCount = 0;

      for (let round = 0; round < 5; round += 1) {
        const user = await seedUser(pool, { email: `owner-${round}@example.com` });
        const owners = {
          async ownerRoleId(companyId) {
            const { rows } = await pool.query(
              `select r.id from role r
                 where r.company_id = $1 and r.is_system and r.name = 'Owner'`,
              [companyId.value],
            );

            if (rows[0] === undefined) {
              throw new Error(`no owner role for company ${companyId.value}`);
            }

            return new RoleId(rows[0].id);
          },
        };
        const results = await Promise.allSettled([
          creating(adapter, user.id),
          SuspendUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            owners,
            adapter.sessions,
            fixedClock(T0),
            { userId: user.id },
          ),
        ]);
        const created = results[0];
        const suspended = results[1];

        assert.equal(
          created.status === "fulfilled" || suspended.status === "fulfilled",
          true,
          "one of the two operations wins coherently",
        );

        if (created.status === "fulfilled") {
          createdCount += 1;
          const { rows } = await pool.query(
            `select u.status as user_status
               from membership m
               join "user" u on u.id = m.user_id
              where m.company_id = $1 and m.user_id = $2`,
            [created.value.company.id.value, user.id],
          );

          assert.equal(rows[0]?.user_status, "active", "the creator owner remains active");
          assert.equal(suspended.status, "rejected", "suspending the sole owner is refused");
          assert.equal(suspended.reason.name, "LastActiveOwnerCannotBeSuspendedError");
        } else {
          assert.equal(created.reason.name, "OwnerUserNotActiveError");
          assert.equal(await countRows(pool, "company"), createdCount);
        }
      }
    });
  },
);
