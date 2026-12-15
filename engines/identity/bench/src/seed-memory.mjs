import {
  Company,
  CompanyId,
  Credential,
  Email,
  Invitation,
  InvitationId,
  Membership,
  MembershipId,
  Role,
  RoleId,
  Session,
  SessionId,
  Slug,
  User,
  UserId,
} from "@pazos-dev/identity-core";

import { PASSWORD, ROLE_SEEDS } from "./catalog.mjs";

export async function seedMemory(ports, plan) {
  const now = plan.now;
  const passwordHash = await ports.hasher.hash(PASSWORD);

  for (const company of plan.companies) {
    await ports.companies.insert(
      new Company({
        id: new CompanyId(company.id),
        name: company.name,
        slug: new Slug(company.slug),
        status: "active",
      }),
    );

    for (const seed of ROLE_SEEDS) {
      const id = company.roles[seed.name.toLowerCase()].id;
      const role = new Role({
        id: new RoleId(id),
        companyId: new CompanyId(company.id),
        name: seed.name,
        isSystem: seed.isSystem === true,
        permissionKeys: seed.permissionKeys,
      });

      await ports.roles.insert(role);
    }
  }

  for (const user of plan.users) {
    await ports.users.insert(
      new User({
        id: new UserId(user.id),
        email: new Email(user.email),
        status: "active",
        emailVerifiedAt: now,
      }),
    );
    await ports.credentials.save(
      new Credential({
        userId: new UserId(user.id),
        passwordHash,
        algorithm: ports.hasher.algorithm,
        updatedAt: now,
      }),
    );
    await ports.memberships.insert(
      new Membership({
        id: new MembershipId(user.membershipId),
        companyId: new CompanyId(user.companyId),
        userId: new UserId(user.id),
        status: "active",
        roleIds: user.roleIds.map((roleId) => new RoleId(roleId)),
      }),
    );
  }

  for (const spare of plan.spares) {
    await ports.users.insert(
      new User({
        id: new UserId(spare.id),
        email: new Email(spare.email),
        status: "active",
        emailVerifiedAt: now,
      }),
    );
  }

  const usersById = new Map(plan.users.map((user) => [user.id, user]));

  for (const session of [
    ...plan.sessions.validate,
    ...plan.sessions.refresh,
    ...plan.sessions.revoke,
  ]) {
    const user = usersById.get(session.userId);

    await ports.sessions.insert(
      Session.open({
        id: new SessionId(session.id),
        userId: new UserId(user.id),
        companyId: new CompanyId(user.companyId),
        tokenHash: await ports.tokens.hash(session.token),
        now,
      }),
    );
  }

  for (const invitation of plan.invitations) {
    await ports.invitations.insert(
      new Invitation({
        id: new InvitationId(invitation.id),
        companyId: new CompanyId(invitation.companyId),
        email: new Email(invitation.email),
        roleIds: invitation.roleIds.map((roleId) => new RoleId(roleId)),
        expiresAt: invitation.expiresAt,
        tokenHash: await ports.tokens.hash(invitation.token),
        invitedByUserId: new UserId(invitation.invitedByUserId),
      }),
    );
  }
}
