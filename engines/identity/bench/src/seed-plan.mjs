import { createHash } from "node:crypto";

import { ROLE_SEEDS } from "./catalog.mjs";

// Plan de siembra deterministico a partir de `--seed`: los mismos ids, correos y tokens en cada
// corrida, en una base descartable nueva. Las entidades se crean con las factories del dominio en
// memoria y con SQL por lotes en PostgreSQL, pero las dos usan exactamente este plan.

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_POOL_CAP = 10_000;

function digest(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function uuidFor(seed, kind, index) {
  const hex = digest(`${seed}:${kind}:${index}`).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function buildSeedPlan(config, now = new Date()) {
  const { users: userCount, companies: companyCount, seed } = config;
  const tag = digest(seed).slice(0, 8);
  const companies = [];

  for (let index = 0; index < companyCount; index += 1) {
    const id = uuidFor(seed, "company", index);
    const roles = Object.fromEntries(
      ROLE_SEEDS.map((role) => [
        role.name.toLowerCase(),
        { id: uuidFor(seed, `role-${role.name.toLowerCase()}`, index), name: role.name },
      ]),
    );

    companies.push({
      index,
      id,
      name: `Bench Company ${index}`,
      slug: `bench-${tag}-${index}`,
      ownerUserId: uuidFor(seed, "user", index),
      ownerMembershipId: uuidFor(seed, "membership", index),
      roles,
    });
  }

  const users = [];

  for (let index = 0; index < userCount; index += 1) {
    const companyIndex = index % companyCount;
    const company = companies[companyIndex];
    const isOwner = index < companyCount;

    users.push({
      index,
      id: uuidFor(seed, "user", index),
      email: `user${index}@bench.example`,
      companyIndex,
      companyId: company.id,
      membershipId: uuidFor(seed, "membership", index),
      roleIds: [isOwner ? company.roles.owner.id : company.roles.member.id],
      isOwner,
    });
  }

  const spares = [];

  for (let index = 0; index < config.spares; index += 1) {
    spares.push({
      index,
      id: uuidFor(seed, "spare", index),
      email: `spare${index}@bench.example`,
    });
  }

  const sessionPool = Math.min(userCount, SESSION_POOL_CAP);
  const sessions = { validate: [], refresh: [], revoke: [] };

  for (let index = 0; index < sessionPool; index += 1) {
    const user = users[index];

    sessions.validate.push(sessionOf(seed, "validate", index, user, now));
    sessions.refresh.push(sessionOf(seed, "refresh", index, user, now));
  }

  for (let index = 0; index < config.revocations; index += 1) {
    const user = users[index % userCount];
    sessions.revoke.push(sessionOf(seed, "revoke", index, user, now));
  }

  const invitations = [];

  for (let index = 0; index < config.invitations; index += 1) {
    const company = companies[index % companyCount];
    invitations.push({
      index,
      id: uuidFor(seed, "invitation", index),
      companyIndex: company.index,
      companyId: company.id,
      email: inviteEmail(seed, index),
      token: `invite-${tag}-${index}`,
      invitedByUserId: company.ownerUserId,
      roleIds: [company.roles.member.id],
      expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
    });
  }

  return {
    seed,
    tag,
    now,
    companies,
    users,
    spares,
    sessions,
    invitations,
    counts: {
      users: userCount,
      companies: companyCount,
      spares: spares.length,
      validateSessions: sessions.validate.length,
      refreshSessions: sessions.refresh.length,
      revocations: sessions.revoke.length,
      invitations: invitations.length,
      regularMemberships: Math.max(0, userCount - companyCount),
    },
  };
}

function sessionOf(seed, kind, index, user, now) {
  const tag = digest(seed).slice(0, 8);

  return {
    index,
    id: uuidFor(seed, `session-${kind}`, index),
    token: `${kind}-${tag}-${index}`,
    userId: user.id,
    companyId: user.companyId,
    issuedAt: new Date(now.getTime()),
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    absoluteExpiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
  };
}

export function inviteEmail(seed, index) {
  return `invite-${digest(seed).slice(0, 8)}-${index}@bench.example`;
}

export { uuidFor, SESSION_TTL_MS };
