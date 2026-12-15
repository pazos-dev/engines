import assert from "node:assert/strict";

import {
  AcceptInvitation,
  Email,
  Invitation,
  InvitationId,
  InviteMember,
  PermissionCatalog,
  RevokeInvitation,
} from "@pazos-dev/identity-core";

import { PgDatabase, PgInvitationRepository } from "../dist/index.js";
import { adapterOf, seatLimitReader } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  at,
  companyIdOf,
  countRows,
  countWhere,
  fixedClock,
  membershipOf,
  roleIdOf,
  seedCompany,
  seedPermission,
  seedRole,
  seedUser,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

const CATALOG = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "contability.entry.write" },
]);

const RAW_TOKEN = "invitation-link-token-t11";

function actorOf(company, membership) {
  return {
    companyId: company.id,
    userId: membership.userId.value,
    membershipId: membership.id.value,
  };
}

function ownersOf(ownerRoleId) {
  return { ownerRoleId: async () => roleIdOf(ownerRoleId) };
}

function inviting(adapter, company, ownerRoleId, ownerMembership, email) {
  return InviteMember.execute(
    adapter.memberships,
    adapter.roles,
    adapter.seats,
    adapter.seatUsage,
    adapter.pendingInvitations,
    adapter.invitations,
    adapter.companyPermissions,
    adapter.catalog,
    adapter.companies,
    adapter.users,
    adapter.companyWork,
    adapter.tokens,
    adapter.ids,
    fixedClock(T0),
    {
      companyId: company.id,
      ownerRoleId,
      email,
      roleIds: [],
      actor: actorOf(company, ownerMembership),
    },
  );
}

function accepting(adapter, { token = RAW_TOKEN, owners, clock = fixedClock(T0) } = {}) {
  return AcceptInvitation.execute(
    adapter.users,
    adapter.memberships,
    adapter.membershipExistence,
    adapter.roles,
    owners,
    adapter.companies,
    adapter.invitations,
    adapter.challenges,
    adapter.companyPermissions,
    adapter.catalog,
    adapter.companyWork,
    adapter.tokens,
    adapter.ids,
    clock,
    { token },
  );
}

function revoking(adapter, company, actor, invitationId, clock = fixedClock(T0)) {
  return RevokeInvitation.execute(
    adapter.memberships,
    adapter.roles,
    adapter.invitations,
    adapter.companyPermissions,
    adapter.catalog,
    adapter.companies,
    adapter.users,
    adapter.companyWork,
    clock,
    { companyId: company.id, invitationId, actor },
  );
}

async function seedInvitation(adapter, { companyId, email, roleIds, invitedByUserId }) {
  const invitation = new Invitation({
    id: new InvitationId(uuid()),
    companyId: companyIdOf(companyId),
    email: new Email(email),
    roleIds: roleIds.map((roleId) => roleIdOf(roleId)),
    expiresAt: at(24 * 60 * 60 * 1000),
    tokenHash: await adapter.tokens.hash(RAW_TOKEN),
    ...(invitedByUserId === undefined ? {} : { invitedByUserId: userIdOf(invitedByUserId) }),
  });

  await adapter.invitations.insert(invitation);

  return invitation;
}

async function invitationFixture(pool, { withPermissions = false } = {}) {
  const adapter = adapterOf(pool, {
    catalog: CATALOG,
    seats: seatLimitReader(5),
  });
  const company = await seedCompany(pool);
  const owner = await seedUser(pool, { email: "owner@example.com" });

  if (withPermissions) {
    for (const key of CATALOG.keys()) {
      await seedPermission(pool, key);
    }
  }

  const ownerRole = await seedRole(pool, {
    companyId: company.id,
    name: "Owner",
    isSystem: true,
    permissionKeys: withPermissions ? ["inventory.stock.read"] : [],
  });
  const memberRole = await seedRole(pool, {
    companyId: company.id,
    name: "Member",
    permissionKeys: withPermissions ? ["inventory.stock.read"] : [],
  });
  const ownerMembership = membershipOf({
    companyId: company.id,
    userId: owner.id,
    roleIds: [ownerRole.id],
  });

  await adapter.memberships.insert(ownerMembership);

  return { adapter, company, owner, ownerRole, memberRole, ownerMembership };
}

integrationTest(
  "duplicate pending invitations for the same company and email are rejected under concurrency",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, company, ownerRole, ownerMembership } = await invitationFixture(pool);

      const results = await Promise.allSettled([
        inviting(adapter, company, ownerRole.id, ownerMembership, "Ana@Example.COM"),
        inviting(adapter, company, ownerRole.id, ownerMembership, "ana@example.com"),
      ]);

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");

      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "InvitationAlreadyPendingError");
      assert.equal(
        await countWhere(pool, "invitation", "status = 'pending'", []),
        1,
        "queda una sola invitacion pendiente",
      );
    });
  },
);

integrationTest("migration v6 rejects a second pending invitation at the database", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const invitations = new PgInvitationRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const common = {
      companyId: companyIdOf(company.id),
      email: new Email("dup@example.com"),
      expiresAt: at(24 * 60 * 60 * 1000),
    };

    await invitations.insert(
      new Invitation({
        id: new InvitationId(uuid()),
        ...common,
        tokenHash: "sha256:" + "1".repeat(64),
      }),
    );

    await assert.rejects(
      () =>
        invitations.insert(
          new Invitation({
            id: new InvitationId(uuid()),
            ...common,
            tokenHash: "sha256:" + "2".repeat(64),
          }),
        ),
      (error) => {
        assert.equal(error.code, "23505");
        return true;
      },
      "el indice unico parcial de la migracion v6 impide dos pendientes para el mismo correo",
    );
  });
});

integrationTest(
  "AcceptInvitation refuses a role whose permissions changed beyond the inviter and writes nothing",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, company, owner, ownerRole, memberRole } = await invitationFixture(pool, {
        withPermissions: true,
      });

      const invitation = await seedInvitation(adapter, {
        companyId: company.id,
        email: "guest@example.com",
        roleIds: [memberRole.id],
        invitedByUserId: owner.id,
      });

      // El rol gana una clave que el emisor no tiene despues de emitida la invitacion.
      const stored = await adapter.roles.findById(companyIdOf(company.id), roleIdOf(memberRole.id));
      await adapter.roles.update(
        stored.withPermissions(["inventory.stock.read", "contability.entry.write"]),
      );

      await assert.rejects(
        () => accepting(adapter, { owners: ownersOf(ownerRole.id) }),
        (error) => {
          assert.equal(error.name, "RoleEscalationDeniedError");
          return true;
        },
      );

      assert.equal(await countRows(pool, "user"), 1, "solo queda el usuario emisor");
      assert.equal(await countRows(pool, "membership"), 1, "solo queda la membresia emisora");
      assert.equal(await countRows(pool, "identity_challenge"), 0);
      const storedInvitation = await adapter.invitations.findById(
        companyIdOf(company.id),
        invitation.id,
      );
      assert.equal(storedInvitation?.status, "pending");
      assert.equal(
        await countWhere(pool, "invitation", "accepted_at is null", []),
        1,
        "la aceptacion rechazada no escribio accepted_at",
      );
    });
  },
);

integrationTest(
  "concurrent accept and revoke serialize under the company lock and leave one terminal state",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, company, ownerRole, memberRole, ownerMembership } =
        await invitationFixture(pool);
      const invitation = await seedInvitation(adapter, {
        companyId: company.id,
        email: "guest@example.com",
        roleIds: [memberRole.id],
      });
      const actor = actorOf(company, ownerMembership);

      const results = await Promise.allSettled([
        accepting(adapter, { owners: ownersOf(ownerRole.id) }),
        revoking(adapter, company, actor, invitation.id.value),
      ]);

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");

      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "InvitationTransitionError");

      const stored = await adapter.invitations.findById(companyIdOf(company.id), invitation.id);

      if (stored.status === "accepted") {
        assert.ok(stored.acceptedAt instanceof Date);
        assert.equal(stored.revokedAt, undefined);
        assert.equal(await countRows(pool, "membership"), 2);
      } else {
        assert.equal(stored.status, "revoked");
        assert.ok(stored.revokedAt instanceof Date);
        assert.equal(stored.acceptedAt, undefined);
        assert.equal(await countRows(pool, "membership"), 1);
        assert.equal(await countRows(pool, "user"), 1);
      }
    });
  },
);

integrationTest(
  "accepting for an existing active account grants the membership without touching the account",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, company, ownerRole, memberRole } = await invitationFixture(pool);
      const existing = await seedUser(pool, {
        email: "existing@example.com",
        emailVerifiedAt: at(-1000),
      });
      await seedInvitation(adapter, {
        companyId: company.id,
        email: "existing@example.com",
        roleIds: [memberRole.id],
      });

      const accepted = await accepting(adapter, { owners: ownersOf(ownerRole.id) });

      assert.equal(accepted.user.id.value, existing.id);
      assert.equal(accepted.emailVerificationToken, null);
      assert.equal(accepted.membership.userId.value, existing.id);
      assert.equal(await countRows(pool, "identity_challenge"), 0);
      assert.equal(await countRows(pool, "credential"), 0);
      assert.equal(await countRows(pool, "session"), 0);

      const { rows } = await pool.query(
        'select email, status, email_verified_at from "user" where id = $1',
        [existing.id],
      );

      assert.equal(rows[0].email, "existing@example.com");
      assert.equal(rows[0].status, "active");
      assert.equal(rows[0].email_verified_at.getTime(), at(-1000).getTime());
      assert.equal(await countWhere(pool, "invitation", "accepted_at = $1", [T0]), 1);
    });
  },
);

integrationTest(
  "accepting for a suspended or deleted account is rejected with nothing written",
  async () => {
    for (const status of ["suspended", "deleted"]) {
      await withAdapterDatabase(async ({ pool }) => {
        const { adapter, company, ownerRole, memberRole } = await invitationFixture(pool);
        const existing = await seedUser(pool, { email: "inactive@example.com" });

        await pool.query('update "user" set status = $2 where id = $1', [existing.id, status]);
        const invitation = await seedInvitation(adapter, {
          companyId: company.id,
          email: "inactive@example.com",
          roleIds: [memberRole.id],
        });

        await assert.rejects(
          () => accepting(adapter, { owners: ownersOf(ownerRole.id) }),
          (error) => {
            assert.equal(error.name, "InvitationRecipientNotActiveError");
            return true;
          },
        );

        assert.equal(await countRows(pool, "membership"), 1);
        assert.equal(await countRows(pool, "identity_challenge"), 0);
        const stored = await adapter.invitations.findById(companyIdOf(company.id), invitation.id);
        assert.equal(stored?.status, "pending");
        assert.equal(await countWhere(pool, "invitation", "accepted_at is null", []), 1);
      });
    }
  },
);
