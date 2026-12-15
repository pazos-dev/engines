import assert from "node:assert/strict";

import { CreateCompany } from "@pazos-dev/identity-core";

import { adapterOf, seatLimitReader } from "./helpers/adapter.mjs";
import { PG_ERROR, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  companyIdOf,
  countRows,
  fixedClock,
  seedPermission,
  seedUser,
} from "./helpers/identity.mjs";

// T1 / S1 / A1: el alta de una compania parte de un solo usuario. La compania, sus roles iniciales,
// la membresia del owner y su membership_role son una sola transaccion; si algo falla no queda nada.
// Las pruebas parten de cero roles y cero companias: el consumidor no pre-crea el rol owner.

function creating(adapter, input) {
  return CreateCompany.execute(
    adapter.companies,
    adapter.memberships,
    adapter.roles,
    adapter.users,
    adapter.companyWork,
    adapter.ids,
    fixedClock(T0),
    input,
    adapter.seats,
  );
}

const OWNER_TEMPLATE = [
  { name: "Owner", isOwner: true },
  { name: "Member", permissionKeys: [] },
];

async function assertEmptyCompanyTables(pool, label) {
  assert.equal(await countRows(pool, "company"), 0, `${label}: no quedo compania`);
  assert.equal(await countRows(pool, "role"), 0, `${label}: no quedo rol`);
  assert.equal(await countRows(pool, "membership"), 0, `${label}: no quedo membresia`);
  assert.equal(await countRows(pool, "membership_role"), 0, `${label}: no quedo membership_role`);
}

integrationTest(
  "CreateCompany creates the company, its roles, the owner membership and membership_role from a user",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      const adapter = adapterOf(pool, { seats: seatLimitReader(5) });

      await seedPermission(pool, "ledger.entry.read");

      assert.equal(await countRows(pool, "company"), 0);
      assert.equal(await countRows(pool, "role"), 0);

      const result = await creating(adapter, {
        name: "Acme",
        ownerUserId: user.id,
        roles: [
          { name: "Owner", isOwner: true, permissionKeys: ["ledger.entry.read"] },
          { name: "Member" },
        ],
      });

      assert.equal(result.company.status, "active");
      assert.equal(result.company.slug.value, "acme");
      assert.equal(result.membership.status, "active");
      assert.equal(result.membership.userId.value, user.id);
      assert.deepEqual(
        result.events.map((event) => event.type),
        ["CompanyCreated", "MemberJoined"],
      );

      const roles = await adapter.roles.listByCompany(result.company.id);
      const ownerRole = roles.find((role) => role.name === "Owner");
      const memberRole = roles.find((role) => role.name === "Member");

      assert.ok(ownerRole !== undefined, "el rol owner quedo creado");
      assert.ok(memberRole !== undefined, "el rol base de la plantilla quedo creado");
      assert.equal(ownerRole.isSystem, true, "el rol owner es de sistema");
      assert.deepEqual(ownerRole.permissionKeys, ["ledger.entry.read"]);
      assert.equal(memberRole.isSystem, false);

      const storedMembership = await adapter.memberships.findById(
        result.company.id,
        result.membership.id,
      );

      assert.ok(storedMembership !== null);
      assert.deepEqual(
        storedMembership.roleIds.map((roleId) => roleId.value),
        [ownerRole.id.value],
        "membership_role tiene el rol owner asignado",
      );
      assert.equal(await countRows(pool, "company"), 1);
      assert.equal(await countRows(pool, "role"), 2);
      assert.equal(await countRows(pool, "membership"), 1);
      assert.equal(await countRows(pool, "membership_role"), 1);
    });
  },
);

integrationTest(
  "CreateCompany refuses a suspended or deleted owner and leaves no partial rows",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      const adapter = adapterOf(pool, { seats: seatLimitReader(5) });

      for (const status of ["suspended", "deleted"]) {
        await pool.query(`update "user" set status = $2 where id = $1`, [user.id, status]);

        await assert.rejects(
          () =>
            creating(adapter, {
              name: "Acme",
              ownerUserId: user.id,
              roles: OWNER_TEMPLATE,
            }),
          (error) => {
            assert.equal(error.name, "OwnerUserNotActiveError");
            return true;
          },
        );

        await assertEmptyCompanyTables(pool, status);
      }
    });
  },
);

integrationTest(
  "CreateCompany rolls back the company it inserted when the new company limit is below one",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      let insideCompany = null;
      const seats = seatLimitReader(0, async (companyId) => {
        insideCompany = await adapter.companies.findById(companyIdOf(companyId));
      });
      const adapter = adapterOf(pool, { seats });

      await assert.rejects(
        () =>
          creating(adapter, {
            name: "Acme",
            ownerUserId: user.id,
            roles: OWNER_TEMPLATE,
          }),
        (error) => {
          assert.equal(error.name, "SeatLimitReachedError");
          return true;
        },
      );

      assert.ok(
        insideCompany !== null,
        "el limite se consulto cuando la compania ya existia en la transaccion",
      );
      await assertEmptyCompanyTables(pool, "maxUsers < 1");
    });
  },
);

integrationTest(
  "CreateCompany rolls back the company and the roles already inserted when a later role fails",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      const adapter = adapterOf(pool, { seats: seatLimitReader(5) });

      await assert.rejects(
        () =>
          creating(adapter, {
            name: "Acme",
            ownerUserId: user.id,
            roles: [{ name: "Owner", isOwner: true }, { name: "owner" }],
          }),
        (error) => {
          assert.equal(error.code, PG_ERROR.UNIQUE_VIOLATION);
          return true;
        },
      );

      await assertEmptyCompanyTables(pool, "fallo a mitad de los roles");
    });
  },
);
