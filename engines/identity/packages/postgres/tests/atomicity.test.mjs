import assert from "node:assert/strict";

import {
  AcceptInvitation,
  CompanyId,
  Email,
  IdentityChallenge,
  Invitation,
  InvitationId,
  Login,
  PermissionCatalog,
  Register,
  RoleId,
} from "@pazos-dev/identity-core";

import {
  PgCompanyPermissionRepository,
  PgCompanyRepository,
  PgCompanyUnitOfWork,
  PgCredentialRepository,
  PgDatabase,
  PgIdentityChallengeRepository,
  PgInvitationRepository,
  PgMembershipExistenceReader,
  PgMembershipRepository,
  PgRoleRepository,
  PgSessionRepository,
  PgUserRepository,
  PgUserUnitOfWork,
} from "../dist/index.js";
import { PG_ERROR, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  PASSWORD_HASH,
  T0,
  at,
  brokenClock,
  countRows,
  emailOf,
  fakeHasher,
  fakeTokens,
  fixedClock,
  roleIdOf,
  seedCompany,
  seedCredential,
  seedRole,
  seedUser,
  sessionOf,
  userIdOf,
  uuid,
  uuidGenerator,
} from "./helpers/identity.mjs";

// La atomicidad que el core no puede dar: `Register` (usuario + credencial), `Login` (revocar la anterior
// + insertar la nueva) y `AcceptInvitation` (usuario, desafio, invitacion y membresia) son varias
// escrituras. Escritas de a una, un corte en el medio deja una base a medias. Escritas adentro de la
// unidad de trabajo, el error del medio deshace todo, y cada prueba lo verifica leyendo lo que **no**
// quedo. La prueba de control, sin la transaccion, muestra el mismo fallo dejando basura: sin ese control
// la prueba positiva no probaria que es la transaccion lo que hace la diferencia.

const PASSWORD = "correct horse battery staple";
const RAW_INVITATION_TOKEN = "invitation-link-token-0001";

function adapterOf(pool) {
  const database = new PgDatabase(pool);

  return {
    database,
    unitOfWork: new PgCompanyUnitOfWork(database),
    usersWork: new PgUserUnitOfWork(database),
    users: new PgUserRepository(database),
    credentials: new PgCredentialRepository(database),
    sessions: new PgSessionRepository(database),
    companies: new PgCompanyRepository(database),
    memberships: new PgMembershipRepository(database),
    membershipExistence: new PgMembershipExistenceReader(database),
    roles: new PgRoleRepository(database),
    invitations: new PgInvitationRepository(database),
    challenges: new PgIdentityChallengeRepository(database),
    companyPermissions: new PgCompanyPermissionRepository(database),
    catalog: new PermissionCatalog([]),
    owners: { ownerRoleId: async () => new RoleId(uuid()) },
    hasher: fakeHasher(),
    tokens: fakeTokens(),
    ids: uuidGenerator(),
  };
}

function registerIn(adapter, clock, email) {
  return Register.execute(
    adapter.usersWork,
    adapter.users,
    adapter.credentials,
    adapter.challenges,
    adapter.hasher,
    adapter.ids,
    adapter.tokens,
    clock,
    { email, password: PASSWORD },
  );
}

function loginIn(adapter, clock, email, companyId) {
  return Login.execute(
    adapter.usersWork,
    adapter.users,
    adapter.credentials,
    adapter.memberships,
    adapter.companies,
    adapter.sessions,
    adapter.hasher,
    adapter.tokens,
    adapter.ids,
    clock,
    { email, password: PASSWORD, companyId },
  );
}

async function awaiting(adapter, { companyId, email, roleIds }) {
  return new Invitation({
    id: new InvitationId(uuid()),
    companyId: new CompanyId(companyId),
    email: new Email(email),
    roleIds,
    expiresAt: at(24 * 60 * 60 * 1000),
    tokenHash: await adapter.tokens.hash(RAW_INVITATION_TOKEN),
  });
}

function accepting(adapter, tokens = adapter.tokens) {
  return AcceptInvitation.execute(
    adapter.users,
    adapter.memberships,
    adapter.membershipExistence,
    adapter.roles,
    adapter.owners,
    adapter.companies,
    adapter.invitations,
    adapter.challenges,
    adapter.companyPermissions,
    adapter.catalog,
    adapter.unitOfWork,
    tokens,
    adapter.ids,
    fixedClock(T0),
    { token: RAW_INVITATION_TOKEN },
  );
}

integrationTest(
  "Register inside run is all or nothing when it fails after writing the user",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const email = "newcomer@example.com";

      // La falla esta en el medio del caso de uso: el usuario ya se escribio y el instante que la credencial
      // necesita no es valido. El rollback tiene que deshacer la primera escritura.
      await assert.rejects(
        () => adapter.unitOfWork.run(() => registerIn(adapter, brokenClock(), email)),
        (error) => {
          assert.equal(error.name, "InvalidCredentialInstantError");
          return true;
        },
        "el error del medio es el del dominio del core, no uno inventado por la prueba",
      );

      assert.equal(await adapter.users.findByEmail(emailOf(email)), null);
      assert.equal(await countRows(pool, "user"), 0, "el usuario del alta que fallo no quedo");
      assert.equal(await countRows(pool, "credential"), 0);
    });
  },
);

integrationTest(
  "without the transaction the same Register failure leaves a user without credential",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const email = "halfwritten@example.com";
      const untransacted = {
        run: (work) => work(),
        runLocked: (_userId, work) => work(),
        runLockedWithCompanies: (_userId, _companyIds, work) => work(),
      };

      await assert.rejects(() =>
        registerIn({ ...adapter, usersWork: untransacted }, brokenClock(), email),
      );

      const left = await adapter.users.findByEmail(emailOf(email));

      assert.ok(
        left !== null,
        "sin transaccion la primera escritura queda: es el riesgo que Register anota",
      );
      assert.equal(
        await adapter.credentials.findByUserId(left.id),
        null,
        "la credencial no llego a existir",
      );
    });
  },
);

integrationTest("Register inside run commits the user and the credential together", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const email = "kept@example.com";

    await adapter.unitOfWork.run(() => registerIn(adapter, fixedClock(T0), email));

    const user = await adapter.users.findByEmail(emailOf(email));

    assert.ok(user !== null);
    assert.equal(user.isEmailVerified, false);
    assert.equal(await countRows(pool, "user"), 1);
    assert.equal((await adapter.credentials.findByUserId(user.id))?.passwordHash, PASSWORD_HASH);
  });
});

integrationTest(
  "Login is atomic on its own: a failed login does not revoke the previous session",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { email: "ana@example.com", companyId: company.id });
      const live = sessionOf({
        userId: user.id,
        companyId: company.id,
        tokenHash: "sha256:" + "a".repeat(64),
      });

      await seedCredential(pool, { userId: user.id, passwordHash: PASSWORD_HASH });
      await adapter.sessions.insert(live);

      // La falla ocurre despues de la revocacion: el token nuevo reusa el hash del que ya existe, asi que
      // el alta choca con el unico `token_hash`. La transaccion la abre el propio login, y el rollback
      // tiene que devolver la revocacion.
      const collidingTokens = {
        issue: async () => ({ token: "collision-token", tokenHash: live.tokenHash }),
        hash: adapter.tokens.hash,
      };
      const failing = { ...adapter, tokens: collidingTokens };

      await assert.rejects(
        () => loginIn(failing, fixedClock(T0), user.email, company.id),
        (error) => {
          assert.equal(error.code, PG_ERROR.UNIQUE_VIOLATION);
          return true;
        },
      );

      const alive = await adapter.sessions.listActiveByUser(userIdOf(user.id), at(60_000));

      assert.deepEqual(
        alive.map((session) => session.id.value),
        [live.id.value],
        "la sesion anterior sigue viva porque el login no llego a terminar",
      );
      assert.equal(await countRows(pool, "session"), 1, "la sesion nueva no quedo escrita");
    });
  },
);

integrationTest(
  "without the user unit of work the same Login failure leaves the user without any session",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { email: "ana@example.com", companyId: company.id });
      const live = sessionOf({
        userId: user.id,
        companyId: company.id,
        tokenHash: "sha256:" + "a".repeat(64),
      });

      await seedCredential(pool, { userId: user.id, passwordHash: PASSWORD_HASH });
      await adapter.sessions.insert(live);

      // El control: la misma unidad de trabajo, sin la transaccion ni el bloqueo. Si el login no abre su
      // propia transaccion, la revocacion queda escrita y el alta no, y el usuario se queda sin nada.
      const untransacted = {
        run: (work) => work(),
        runLocked: (_userId, work) => work(),
        runLockedWithCompanies: (_userId, _companyIds, work) => work(),
      };
      const collidingTokens = {
        issue: async () => ({ token: "collision-token", tokenHash: live.tokenHash }),
        hash: adapter.tokens.hash,
      };

      await assert.rejects(() =>
        loginIn(
          { ...adapter, usersWork: untransacted, tokens: collidingTokens },
          fixedClock(T0),
          user.email,
          company.id,
        ),
      );

      assert.deepEqual(
        await adapter.sessions.listActiveByUser(userIdOf(user.id), at(60_000)),
        [],
        "la revocacion quedo escrita y la sesion nueva no: el usuario se quedo sin nada",
      );
    });
  },
);

integrationTest(
  "AcceptInvitation refuses a role of another company before writing anything",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const foreignRole = await seedRole(pool, { companyId: other.id, name: "Foreign" });
      const invitation = await awaiting(adapter, {
        companyId: company.id,
        email: "invitee@example.com",
        roleIds: [roleIdOf(foreignRole.id)],
      });

      await adapter.invitations.insert(invitation);

      // S2/A2: el rol se revalida contra la compania adentro del bloqueo, asi que la aceptacion muere
      // con un error con nombre en vez de llegar a la clave foranea compuesta de D35 al final.
      await assert.rejects(
        () => accepting(adapter),
        (error) => {
          assert.equal(error.name, "RoleNotFoundError");
          return true;
        },
      );

      assert.equal(await adapter.users.findByEmail(emailOf("invitee@example.com")), null);
      assert.equal(await countRows(pool, "user"), 0, "el usuario que la aceptacion creo no quedo");
      assert.equal(await countRows(pool, "membership"), 0);
      assert.equal(await countRows(pool, "membership_role"), 0);
      assert.equal(await countRows(pool, "identity_challenge"), 0);

      const stored = await adapter.invitations.findById(new CompanyId(company.id), invitation.id);

      assert.equal(
        stored?.status,
        "pending",
        "la invitacion sigue sirviendo: el enlace no se quemo",
      );
    });
  },
);

integrationTest(
  "AcceptInvitation inside runLocked undoes the user and the membership it wrote",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const role = await seedRole(pool, { companyId: company.id, name: "Member" });
      const invitation = await awaiting(adapter, {
        companyId: company.id,
        email: "invitee@example.com",
        roleIds: [roleIdOf(role.id)],
      });

      await adapter.invitations.insert(invitation);

      // El fallo esta al final: el desafio de verificacion que la aceptacion emite choca contra el que ya
      // tiene otro usuario. Para entonces el usuario, su membresia y su rol ya se habian escrito, y el
      // rollback tiene que deshacer las tres escrituras.
      const takenHash = await adapter.tokens.hash("taken-verification-token");
      const otherUser = await seedUser(pool, { email: "other@example.com" });
      await adapter.challenges.insert({
        userId: userIdOf(otherUser.id),
        challenge: new IdentityChallenge({
          tokenHash: takenHash,
          purpose: "verify_email",
          expiresAt: at(60 * 60 * 1000),
        }),
      });
      const collidingTokens = {
        hash: adapter.tokens.hash,
        issue: async () => ({ token: "colliding-verification-token", tokenHash: takenHash }),
      };

      await assert.rejects(
        () => accepting(adapter, collidingTokens),
        (error) => {
          assert.equal(error.code, PG_ERROR.UNIQUE_VIOLATION);
          return true;
        },
      );

      assert.equal(await adapter.users.findByEmail(emailOf("invitee@example.com")), null);
      assert.equal(
        await countRows(pool, "user"),
        1,
        "solo queda el usuario que ya existia: el que la aceptacion creo no quedo",
      );
      assert.equal(await countRows(pool, "membership"), 0);
      assert.equal(await countRows(pool, "membership_role"), 0);
      assert.equal(
        await countRows(pool, "identity_challenge"),
        1,
        "el desafio del otro usuario es el unico que queda",
      );

      const stored = await adapter.invitations.findById(new CompanyId(company.id), invitation.id);

      assert.equal(
        stored?.status,
        "pending",
        "la invitacion sigue sirviendo: el enlace no se quemo",
      );
    });
  },
);

integrationTest("AcceptInvitation inside runLocked commits the whole acceptance", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const company = await seedCompany(pool);
    const role = await seedRole(pool, { companyId: company.id, name: "Member" });
    const invitation = await awaiting(adapter, {
      companyId: company.id,
      email: "invitee@example.com",
      roleIds: [roleIdOf(role.id)],
    });

    await adapter.invitations.insert(invitation);

    const result = await accepting(adapter);
    const user = await adapter.users.findByEmail(emailOf("invitee@example.com"));

    assert.ok(user !== null);
    assert.equal(result.membership.status, "active");
    assert.equal(await countRows(pool, "membership"), 1);
    assert.equal(await countRows(pool, "membership_role"), 1);
    assert.equal(await countRows(pool, "identity_challenge"), 1);
    assert.equal(
      (await adapter.invitations.findById(new CompanyId(company.id), invitation.id))?.status,
      "accepted",
    );

    const challenge = await adapter.challenges.findByTokenHash(
      await adapter.tokens.hash(result.emailVerificationToken),
      "verify_email",
    );

    assert.equal(
      challenge?.userId.value,
      user.id.value,
      "el desafio de D40 quedo escrito con su duenio",
    );
  });
});
