import assert from "node:assert/strict";

import {
  Company,
  CompanyId,
  Email,
  Invitation,
  InvitationId,
  Membership,
  MembershipId,
  PermissionKey,
  Role,
  RoleId,
} from "@pazos-dev/identity-core";

import {
  PgCompanyPermissionRepository,
  PgCompanyRepository,
  PgCompanyUnitOfWork,
  PgDatabase,
  PgInvitationRepository,
  PgMembershipRepository,
  PgPendingInvitationReader,
  PgRoleRepository,
} from "../dist/index.js";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  at,
  companyIdOf,
  countRows,
  countWhere,
  roleIdOf,
  seedCompany,
  seedPermission,
  seedRole,
  seedUser,
  slugOf,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

const databaseOf = (pool) => new PgDatabase(pool);

integrationTest(
  "a company round-trips and a taken slug is reported with the stored row",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const companies = new PgCompanyRepository(databaseOf(pool));
      const company = new Company({
        id: new CompanyId(uuid()),
        name: "Acme",
        slug: slugOf("acme"),
      });

      assert.deepEqual(await companies.insert(company), { status: "inserted" });
      assert.equal((await companies.findBySlug(slugOf("acme")))?.id.value, company.id.value);
      assert.equal((await companies.findById(company.id))?.name, "Acme");
      assert.equal(await companies.findById(new CompanyId(uuid())), null);

      const insertion = await companies.insert(
        new Company({ id: new CompanyId(uuid()), name: "Acme Again", slug: slugOf("acme") }),
      );

      assert.equal(insertion.status, "slugTaken");
      assert.equal(
        insertion.company.id.value,
        company.id.value,
        "devuelve la guardada, no la intentada",
      );
      assert.equal(await countRows(pool, "company"), 1);
    });
  },
);

integrationTest(
  "two simultaneous companies with the same slug: one enters, the other is reported",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const companies = new PgCompanyRepository(databaseOf(pool));

      const insertions = await Promise.all([
        companies.insert(
          new Company({ id: new CompanyId(uuid()), name: "One", slug: slugOf("taken") }),
        ),
        companies.insert(
          new Company({ id: new CompanyId(uuid()), name: "Two", slug: slugOf("taken") }),
        ),
      ]);

      assert.deepEqual(insertions.map((insertion) => insertion.status).toSorted(), [
        "inserted",
        "slugTaken",
      ]);
      assert.equal(await countRows(pool, "company"), 1, "el unico de D35 decide la carrera (L24)");
    });
  },
);

integrationTest(
  "update replaces a stored company and refuses an id that is not there",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const companies = new PgCompanyRepository(databaseOf(pool));
      const stored = await seedCompany(pool);
      const company = await companies.findById(companyIdOf(stored.id));

      await companies.update(company.suspend());

      assert.equal((await companies.findById(companyIdOf(stored.id)))?.status, "suspended");

      await assert.rejects(
        () =>
          companies.update(
            new Company({ id: new CompanyId(uuid()), name: "Ghost", slug: slugOf("ghost") }),
          ),
        (error) => {
          assert.equal(error.code, "RECORD_VANISHED");
          return true;
        },
        "un update por id no crea companias",
      );
    });
  },
);

integrationTest("a membership is read with its roles and scoped by company", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const memberships = new PgMembershipRepository(databaseOf(pool));
    const company = await seedCompany(pool);
    const other = await seedCompany(pool, { name: "Other", slug: "other" });
    const user = await seedUser(pool);
    const role = await seedRole(pool, { companyId: company.id, name: "Owner" });
    const membership = new Membership({
      id: new MembershipId(uuid()),
      companyId: companyIdOf(company.id),
      userId: userIdOf(user.id),
      status: "active",
      roleIds: [roleIdOf(role.id)],
    });

    await memberships.insert(membership);

    const listed = await memberships.listByCompany(companyIdOf(company.id));

    assert.equal(listed.length, 1);
    assert.deepEqual(
      listed[0].roleIds.map((roleId) => roleId.value),
      [role.id],
      "los roles viajan con la membresia en una sola lectura",
    );

    const byUser = await memberships.findByCompanyAndUser(
      companyIdOf(company.id),
      userIdOf(user.id),
    );

    assert.equal(byUser?.id.value, membership.id.value);
    assert.equal(
      await memberships.findById(companyIdOf(other.id), membership.id),
      null,
      "una membresia de otro inquilino con el mismo id no existe (D35)",
    );
  });
});

integrationTest(
  "a second membership for the same user and company is refused by the unique",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const memberships = new PgMembershipRepository(databaseOf(pool));
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const props = {
        companyId: companyIdOf(company.id),
        userId: userIdOf(user.id),
      };

      await memberships.insert(
        new Membership({ id: new MembershipId(uuid()), status: "active", ...props }),
      );

      const raced = await memberships.insert(
        new Membership({ id: new MembershipId(uuid()), status: "active", ...props }),
      );

      assert.equal(
        raced.status,
        "alreadyExists",
        "membership(company_id, user_id) es el unico de D35 y el puerto informa la carrera",
      );
      assert.equal(raced.membership.userId.value, user.id);
    });
  },
);

integrationTest("a membership of one company cannot receive a role of another", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const memberships = new PgMembershipRepository(databaseOf(pool));
    const company = await seedCompany(pool);
    const other = await seedCompany(pool, { name: "Other", slug: "other" });
    const user = await seedUser(pool);
    const foreignRole = await seedRole(pool, { companyId: other.id, name: "Foreign" });

    // El alta de una membresia son dos sentencias —la fila y sus roles—, asi que la clave foranea que
    // rechaza el rol ajeno tiene que correr adentro de la transaccion que abre el caso de uso.
    await expectCode(
      new PgCompanyUnitOfWork(databaseOf(pool)).run(() =>
        memberships.insert(
          new Membership({
            id: new MembershipId(uuid()),
            companyId: companyIdOf(company.id),
            userId: userIdOf(user.id),
            status: "active",
            roleIds: [roleIdOf(foreignRole.id)],
          }),
        ),
      ),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "D35 lo impone la clave foranea compuesta, no el caso de uso",
    );
    assert.equal(await countRows(pool, "membership"), 0, "el alta entera se rechaza");
    assert.equal(await countRows(pool, "membership_role"), 0);
  });
});

integrationTest("update replaces the status and the roles of a stored membership", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const memberships = new PgMembershipRepository(databaseOf(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool);
    const first = await seedRole(pool, { companyId: company.id, name: "Owner" });
    const second = await seedRole(pool, { companyId: company.id, name: "Admin" });
    const membership = new Membership({
      id: new MembershipId(uuid()),
      companyId: companyIdOf(company.id),
      userId: userIdOf(user.id),
      status: "active",
      roleIds: [roleIdOf(first.id)],
    });

    await memberships.insert(membership);
    await memberships.update(
      membership.suspend().assignRole(roleIdOf(second.id)).revokeRole(roleIdOf(first.id)),
    );

    const stored = await memberships.findById(companyIdOf(company.id), membership.id);

    assert.equal(stored?.status, "suspended");
    assert.deepEqual(
      stored?.roleIds.map((roleId) => roleId.value),
      [second.id],
      "update escribe el conjunto completo, no un cambio incremental",
    );

    await assert.rejects(
      () =>
        memberships.update(
          new Membership({
            id: new MembershipId(uuid()),
            companyId: companyIdOf(company.id),
            userId: userIdOf(user.id),
            status: "active",
          }),
        ),
      (error) => {
        assert.equal(error.code, "RECORD_VANISHED");
        return true;
      },
    );
  });
});

integrationTest("a role is read with its keys and scoped by company", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const roles = new PgRoleRepository(databaseOf(pool));
    const company = await seedCompany(pool);
    const other = await seedCompany(pool, { name: "Other", slug: "other" });

    await seedPermission(pool, "identity.role.manage");
    await seedPermission(pool, "identity.member.read");

    const role = new Role({
      id: new RoleId(uuid()),
      companyId: companyIdOf(company.id),
      name: "Owner",
      isSystem: true,
      permissionKeys: ["identity.role.manage", "identity.member.read"],
    });

    await roles.insert(role);

    const listed = await roles.listByCompany(companyIdOf(company.id));

    assert.equal(listed.length, 1);
    assert.deepEqual(listed[0].permissionKeys, ["identity.member.read", "identity.role.manage"]);
    assert.equal(listed[0].isSystem, true);
    assert.equal((await roles.findById(companyIdOf(company.id), role.id))?.name, "Owner");
    assert.deepEqual(
      await roles.findByIds(companyIdOf(other.id), [role.id]),
      [],
      "findByIds no cruza el limite entre inquilinos (D35, L15)",
    );
    assert.deepEqual(await roles.findByIds(companyIdOf(company.id), []), []);
  });
});

integrationTest(
  "countMembers counts assignments, including the ones of a removed membership",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const roles = new PgRoleRepository(databaseOf(pool));
      const memberships = new PgMembershipRepository(databaseOf(pool));
      const company = await seedCompany(pool);
      const role = await seedRole(pool, { companyId: company.id, name: "Owner" });
      const member = await seedUser(pool);
      const gone = await seedUser(pool, { email: "gone@example.com" });

      await memberships.insert(
        new Membership({
          id: new MembershipId(uuid()),
          companyId: companyIdOf(company.id),
          userId: userIdOf(member.id),
          status: "active",
          roleIds: [roleIdOf(role.id)],
        }),
      );

      const removed = new Membership({
        id: new MembershipId(uuid()),
        companyId: companyIdOf(company.id),
        userId: userIdOf(gone.id),
        status: "active",
        roleIds: [roleIdOf(role.id)],
      });

      await memberships.insert(removed);
      await memberships.update(removed.remove());

      assert.equal(
        await roles.countMembers(companyIdOf(company.id), roleIdOf(role.id)),
        2,
        "una membresia dada de baja sigue apuntando al rol y su clave foranea sigue ahi (S16)",
      );
    });
  },
);

integrationTest("update replaces the permission keys of a stored role", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const roles = new PgRoleRepository(databaseOf(pool));
    const company = await seedCompany(pool);

    await seedPermission(pool, "identity.role.manage");
    await seedPermission(pool, "identity.member.read");

    const role = await seedRole(pool, { companyId: company.id, name: "Owner" });
    const stored = await roles.findById(companyIdOf(company.id), roleIdOf(role.id));

    await roles.update(stored.withPermissions(["identity.member.read"]));
    assert.deepEqual(
      (await roles.findById(companyIdOf(company.id), roleIdOf(role.id))).permissionKeys,
      ["identity.member.read"],
    );

    await roles.update(stored.withPermissions([]));
    assert.deepEqual(
      (await roles.findById(companyIdOf(company.id), roleIdOf(role.id))).permissionKeys,
      [],
      "un rol sin claves se escribe como un rol sin claves",
    );
    assert.equal(await countRows(pool, "role_permission"), 0);
  });
});

integrationTest("inserting a role with a key the catalog does not have is refused", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const roles = new PgRoleRepository(databaseOf(pool));
    const company = await seedCompany(pool);

    await expectCode(
      roles.insert(
        new Role({
          id: new RoleId(uuid()),
          companyId: companyIdOf(company.id),
          name: "Invented",
          permissionKeys: ["identity.invented.key"],
        }),
      ),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "la clave foranea contra permission(key) impide inventar claves (D17, D28)",
    );
  });
});

integrationTest("deleting a role with members fails and rolls the permissions back", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const roles = new PgRoleRepository(databaseOf(pool));
    const memberships = new PgMembershipRepository(databaseOf(pool));
    const unitOfWork = new PgCompanyUnitOfWork(databaseOf(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool);

    await seedPermission(pool, "identity.role.manage");

    const role = new Role({
      id: new RoleId(uuid()),
      companyId: companyIdOf(company.id),
      name: "Owner",
      permissionKeys: ["identity.role.manage"],
    });

    await roles.insert(role);
    await memberships.insert(
      new Membership({
        id: new MembershipId(uuid()),
        companyId: companyIdOf(company.id),
        userId: userIdOf(user.id),
        status: "active",
        roleIds: [role.id],
      }),
    );

    await assert.rejects(
      () => unitOfWork.run(() => roles.delete(companyIdOf(company.id), role.id)),
      (error) => {
        assert.equal(error.code, PG_ERROR.FOREIGN_KEY_VIOLATION);
        return true;
      },
      "el borrado de un rol con miembros lo rechaza la clave foranea de membership_role",
    );

    const stored = await roles.findById(companyIdOf(company.id), role.id);

    assert.deepEqual(
      stored?.permissionKeys,
      ["identity.role.manage"],
      "el par de sentencias de delete solo es seguro adentro de una transaccion",
    );
  });
});

integrationTest("deleting a role without members removes it and its keys", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const roles = new PgRoleRepository(databaseOf(pool));
    const unitOfWork = new PgCompanyUnitOfWork(databaseOf(pool));
    const company = await seedCompany(pool);

    await seedPermission(pool, "identity.role.manage");

    const role = await seedRole(pool, {
      companyId: company.id,
      name: "Disposable",
      permissionKeys: ["identity.role.manage"],
    });

    await unitOfWork.run(() => roles.delete(companyIdOf(company.id), roleIdOf(role.id)));

    assert.equal(await roles.findById(companyIdOf(company.id), roleIdOf(role.id)), null);
    assert.equal(await countRows(pool, "role_permission"), 0);

    await assert.rejects(
      () => roles.delete(companyIdOf(company.id), roleIdOf(role.id)),
      (error) => {
        assert.equal(error.code, "RECORD_VANISHED");
        return true;
      },
    );
  });
});

integrationTest(
  "an invitation round-trips, is scoped by company and updates its status",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const invitations = new PgInvitationRepository(databaseOf(pool));
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const inviter = await seedUser(pool, { email: "inviter@example.com" });
      const role = await seedRole(pool, { companyId: company.id, name: "Member" });
      const hash = "sha256:" + "f".repeat(64);
      const invitation = new Invitation({
        id: new InvitationId(uuid()),
        companyId: companyIdOf(company.id),
        email: new Email("invitee@example.com"),
        roleIds: [roleIdOf(role.id)],
        expiresAt: at(24 * 60 * 60 * 1000),
        tokenHash: hash,
        invitedByUserId: userIdOf(inviter.id),
      });

      await invitations.insert(invitation);

      const byToken = await invitations.findByTokenHash(hash);

      assert.equal(byToken?.id.value, invitation.id.value);
      assert.equal(byToken?.status, "pending");
      assert.equal(byToken?.invitedByUserId?.value, inviter.id);
      assert.deepEqual(
        byToken?.roleIds.map((roleId) => roleId.value),
        [role.id],
      );
      assert.equal(
        await invitations.findById(companyIdOf(other.id), invitation.id),
        null,
        "una invitacion de otro inquilino con el mismo id no existe (D35)",
      );

      await invitations.update(byToken.accept(at(1000)));

      const accepted = await invitations.findByTokenHash(hash);

      assert.equal(accepted?.status, "accepted");
      assert.equal(accepted?.acceptedAt?.getTime(), at(1000).getTime());
      assert.equal(accepted?.invitedByUserId?.value, inviter.id);
      assert.equal(
        await countWhere(pool, "invitation", "accepted_at = $1 and invited_by_user_id = $2", [
          at(1000),
          inviter.id,
        ]),
        1,
        "accepted_at e invited_by_user_id se persisten en la fila",
      );

      const secondHash = "sha256:" + "e".repeat(64);
      const second = new Invitation({
        id: new InvitationId(uuid()),
        companyId: companyIdOf(company.id),
        email: new Email("revoked@example.com"),
        roleIds: [roleIdOf(role.id)],
        expiresAt: at(24 * 60 * 60 * 1000),
        tokenHash: secondHash,
        invitedByUserId: userIdOf(inviter.id),
      });

      await invitations.insert(second);
      await invitations.update(second.revoke(at(2000)));

      const revoked = await invitations.findByTokenHash(secondHash);

      assert.equal(revoked?.status, "revoked");
      assert.equal(revoked?.revokedAt?.getTime(), at(2000).getTime());
      assert.equal(
        await countWhere(pool, "invitation", "revoked_at = $1", [at(2000)]),
        1,
        "revoked_at se persiste en la fila",
      );

      await assert.rejects(
        () =>
          invitations.update(
            new Invitation({
              id: new InvitationId(uuid()),
              companyId: companyIdOf(company.id),
              email: new Email("ghost@example.com"),
              expiresAt: at(1000),
              tokenHash: "sha256:" + "9".repeat(64),
            }),
          ),
        (error) => {
          assert.equal(error.code, "RECORD_VANISHED");
          return true;
        },
      );
    });
  },
);

integrationTest(
  "the pending invitation reader counts only the pending ones of that company",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const invitations = new PgInvitationRepository(databaseOf(pool));
      const pending = new PgPendingInvitationReader(databaseOf(pool));
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });

      await invitations.insert(invitationOf(company.id, "a@example.com", "pending"));
      await invitations.insert(invitationOf(company.id, "b@example.com", "pending"));
      await invitations.insert(invitationOf(company.id, "c@example.com", "revoked"));
      await invitations.insert(invitationOf(company.id, "d@example.com", "accepted"));
      await invitations.insert(invitationOf(other.id, "e@example.com", "pending"));

      assert.equal(await pending.countPendingByCompany(companyIdOf(company.id), at(0)), 2);
      assert.equal(await pending.countPendingByCompany(companyIdOf(other.id), at(0)), 1);
    });
  },
);

integrationTest(
  "a disabled permission is a row, so disabling twice and enabling twice are safe",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const permissions = new PgCompanyPermissionRepository(databaseOf(pool));
      const company = await seedCompany(pool);

      await seedPermission(pool, "identity.member.read");
      await seedPermission(pool, "identity.role.manage");

      const companyId = companyIdOf(company.id);

      assert.deepEqual(await permissions.listDisabled(companyId), []);

      await permissions.disable(companyId, new PermissionKey("identity.role.manage"));
      await permissions.disable(companyId, new PermissionKey("identity.role.manage"));
      await permissions.disable(companyId, new PermissionKey("identity.member.read"));

      assert.deepEqual(await permissions.listDisabled(companyId), [
        "identity.member.read",
        "identity.role.manage",
      ]);
      assert.equal(await countRows(pool, "company_disabled_permission"), 2);

      await permissions.enable(companyId, new PermissionKey("identity.role.manage"));
      await permissions.enable(companyId, new PermissionKey("identity.role.manage"));

      assert.deepEqual(await permissions.listDisabled(companyId), ["identity.member.read"]);
    });
  },
);

integrationTest("disabling a key that the catalog does not have is refused", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const permissions = new PgCompanyPermissionRepository(databaseOf(pool));
    const company = await seedCompany(pool);

    await expectCode(
      permissions.disable(companyIdOf(company.id), new PermissionKey("identity.invented.key")),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "una compania desactiva un subconjunto del catalogo, nunca inventa claves (S17)",
    );
  });
});

function invitationOf(companyId, email, status) {
  return new Invitation({
    id: new InvitationId(uuid()),
    companyId: companyIdOf(companyId),
    email: new Email(email),
    status,
    expiresAt: at(24 * 60 * 60 * 1000),
    tokenHash: "sha256:" + uuid().replaceAll("-", "").padEnd(64, "0").slice(0, 64),
  });
}
