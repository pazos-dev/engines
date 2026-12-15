import { Credential, Session } from "@pazos-dev/identity-core";

// Puertos funcionales en memoria para el modo `core`: no hay mocks ni libreria de dobles. Cada
// repositorio implementa el contrato real con Map, y `runLocked` usa una cola por clave para
// serializar por compania o usuario como hace el adaptador PostgreSQL con `FOR UPDATE`.

function keyedLock() {
  const tails = new Map();

  return async function locked(key, work) {
    const previous = tails.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);

    tails.set(key, tail);
    await previous;

    try {
      return await work();
    } finally {
      release();

      if (tails.get(key) === tail) {
        tails.delete(key);
      }
    }
  };
}

function companyUserKey(companyId, userId) {
  return `${companyId.value}|${userId.value}`;
}

export function createMemoryBackend({ tokens, hasher, clock, ids }) {
  const state = {
    users: new Map(),
    usersByEmail: new Map(),
    credentials: new Map(),
    companies: new Map(),
    companiesBySlug: new Map(),
    roles: new Map(),
    rolesByCompany: new Map(),
    memberships: new Map(),
    membershipsByCompany: new Map(),
    membershipsByUser: new Map(),
    membershipsByCompanyUser: new Map(),
    sessionsByToken: new Map(),
    sessionsById: new Map(),
    closedSessionIds: new Set(),
    invitationsByToken: new Map(),
    invitationsById: new Map(),
    challenges: new Map(),
    permissions: new Map(),
    companyDisabled: new Map(),
    effectivePermissionReads: 0,
  };

  const lockCompany = keyedLock();
  const lockUser = keyedLock();

  function addToIndex(index, key, value) {
    const set = index.get(key);

    if (set === undefined) {
      index.set(key, new Set([value]));
    } else {
      set.add(value);
    }
  }

  function removeFromIndex(index, key, value) {
    index.get(key)?.delete(value);
  }

  const companies = {
    async findById(companyId) {
      return state.companies.get(companyId.value) ?? null;
    },
    async findBySlug(slug) {
      const id = state.companiesBySlug.get(slug.value);
      return id === undefined ? null : (state.companies.get(id) ?? null);
    },
    async findSettings() {
      return null;
    },
    async insert(company) {
      const existingId = state.companiesBySlug.get(company.slug.value);

      if (existingId !== undefined) {
        return { status: "slugTaken", company: state.companies.get(existingId) };
      }

      state.companies.set(company.id.value, company);
      state.companiesBySlug.set(company.slug.value, company.id.value);
      return { status: "inserted" };
    },
    async update(company) {
      state.companies.set(company.id.value, company);
    },
    async updateName(companyId, name) {
      const company = state.companies.get(companyId.value);

      if (company === undefined) {
        throw new Error(`company vanished: ${companyId.value}`);
      }

      state.companies.set(companyId.value, company.rename(name));
    },
    async updateSettings() {
      throw new Error("updateSettings not used by the benchmark");
    },
  };

  const users = {
    async findByEmail(email) {
      const id = state.usersByEmail.get(email.value);
      return id === undefined ? null : (state.users.get(id) ?? null);
    },
    async findById(userId) {
      return state.users.get(userId.value) ?? null;
    },
    async findSettings() {
      return null;
    },
    async insert(user) {
      const existingId = state.usersByEmail.get(user.email.value);

      if (existingId !== undefined) {
        return { status: "emailTaken", user: state.users.get(existingId) };
      }

      state.users.set(user.id.value, user);
      state.usersByEmail.set(user.email.value, user.id.value);
      return { status: "inserted" };
    },
    async update(user) {
      state.users.set(user.id.value, user);
    },
    async updateSettings() {
      throw new Error("updateSettings not used by the benchmark");
    },
  };

  const credentials = {
    async findByUserId(userId) {
      return state.credentials.get(userId.value) ?? null;
    },
    async save(credential) {
      state.credentials.set(credential.userId.value, credential);
    },
    async recordFailedAttempt(userId, now, policy) {
      const current = state.credentials.get(userId.value);

      if (current === undefined) {
        throw new Error(`credential vanished: ${userId.value}`);
      }

      const failedAttempts = current.failedAttempts + 1;
      const lockedUntil =
        failedAttempts >= policy.maxFailedAttempts
          ? new Date(
              now.getTime() +
                Math.min(
                  policy.maxDelayMs,
                  policy.baseDelayMs * 2 ** (failedAttempts - policy.maxFailedAttempts),
                ),
            )
          : undefined;
      const next = new Credential({
        userId: current.userId,
        passwordHash: current.passwordHash,
        algorithm: current.algorithm,
        updatedAt: current.updatedAt,
        failedAttempts,
        ...(lockedUntil === undefined ? {} : { lockedUntil }),
      });

      state.credentials.set(userId.value, next);
      return { failedAttempts, ...(lockedUntil === undefined ? {} : { lockedUntil }) };
    },
    async resetLockout(userId) {
      const current = state.credentials.get(userId.value);

      if (current === undefined) {
        return;
      }

      state.credentials.set(
        userId.value,
        new Credential({
          userId: current.userId,
          passwordHash: current.passwordHash,
          algorithm: current.algorithm,
          updatedAt: current.updatedAt,
        }),
      );
    },
  };

  function liveById(now) {
    return [...state.sessionsById.values()].filter(
      (session) => !state.closedSessionIds.has(session.id.value) && session.isActiveAt(now),
    );
  }

  function revocableById(now) {
    return [...state.sessionsById.values()].filter(
      (session) =>
        !state.closedSessionIds.has(session.id.value) &&
        !session.isRevoked &&
        !session.isExpiredAt(now),
    );
  }

  function storeSession(session) {
    state.sessionsById.set(session.id.value, session);
    state.sessionsByToken.set(session.tokenHash, session);
  }

  const sessions = {
    async findByTokenHash(tokenHash) {
      return state.sessionsByToken.get(tokenHash) ?? null;
    },
    async findActiveByUser(userId, now) {
      const live = liveById(now).filter((session) => session.userId.equals(userId));
      live.sort((left, right) => right.issuedAt.getTime() - left.issuedAt.getTime());
      return live[0] ?? null;
    },
    async listActiveByUser(userId, now) {
      const live = liveById(now).filter((session) => session.userId.equals(userId));
      live.sort(
        (left, right) =>
          right.issuedAt.getTime() - left.issuedAt.getTime() ||
          right.id.value.localeCompare(left.id.value),
      );
      return live;
    },
    async listRevocableByUser(userId, now) {
      const revocable = revocableById(now).filter((session) => session.userId.equals(userId));
      revocable.sort(
        (left, right) =>
          right.issuedAt.getTime() - left.issuedAt.getTime() ||
          right.id.value.localeCompare(left.id.value),
      );
      return revocable;
    },
    async countLiveByUser(userId, now) {
      return liveById(now).filter((session) => session.userId.equals(userId)).length;
    },
    async closeExpiredByUser(userId, now) {
      let closed = 0;

      for (const session of state.sessionsById.values()) {
        if (
          !session.userId.equals(userId) ||
          state.closedSessionIds.has(session.id.value) ||
          session.isRevoked ||
          !session.isExpiredAt(now)
        ) {
          continue;
        }

        state.closedSessionIds.add(session.id.value);
        closed += 1;
      }

      return closed;
    },
    async insert(session) {
      state.closedSessionIds.delete(session.id.value);
      storeSession(session);
    },
    async revoke(sessionId, now) {
      const session = state.sessionsById.get(sessionId.value);

      if (
        session === undefined ||
        state.closedSessionIds.has(session.id.value) ||
        session.isRevoked ||
        session.isExpiredAt(now)
      ) {
        return false;
      }

      storeSession(session.revoke(now));
      return true;
    },
    async revokeByCompanyAndUser(companyId, userId, now) {
      const revoked = [];

      for (const session of revocableById(now)) {
        if (session.companyId.equals(companyId) && session.userId.equals(userId)) {
          const next = session.revoke(now);
          storeSession(next);
          revoked.push(next);
        }
      }

      return revoked;
    },
    async revokeByCompany(companyId, now) {
      const revoked = [];

      for (const session of revocableById(now)) {
        if (session.companyId.equals(companyId)) {
          const next = session.revoke(now);
          storeSession(next);
          revoked.push(next);
        }
      }

      return revoked;
    },
    async moveCompany(sessionId, previousTokenHash, companyId, now) {
      const session = state.sessionsById.get(sessionId.value);

      if (
        session === undefined ||
        state.closedSessionIds.has(session.id.value) ||
        session.tokenHash !== previousTokenHash ||
        !session.isActiveAt(now)
      ) {
        return false;
      }

      const moved = Session.rehydrate({
        id: session.id,
        userId: session.userId,
        companyId,
        tokenHash: session.tokenHash,
        issuedAt: session.issuedAt,
        expiresAt: session.expiresAt,
        absoluteExpiresAt: session.absoluteExpiresAt,
        ...(session.deviceLabel === undefined ? {} : { deviceLabel: session.deviceLabel }),
      });

      storeSession(moved);
      return true;
    },
    async rotate(previousTokenHash, rotated) {
      const current = state.sessionsByToken.get(previousTokenHash);

      if (
        current === undefined ||
        current.id.value !== rotated.id.value ||
        state.closedSessionIds.has(current.id.value) ||
        current.isRevoked ||
        current.isExpiredAt(rotated.issuedAt)
      ) {
        return false;
      }

      state.sessionsByToken.delete(previousTokenHash);
      storeSession(rotated);
      return true;
    },
  };

  const memberships = {
    async listByCompany(companyId) {
      const membershipIds = state.membershipsByCompany.get(companyId.value) ?? new Set();
      return [...membershipIds].map((id) => state.memberships.get(id)).filter(Boolean);
    },
    async listByUser(userId) {
      const membershipIds = state.membershipsByUser.get(userId.value) ?? new Set();
      return [...membershipIds].map((id) => state.memberships.get(id)).filter(Boolean);
    },
    async findByCompanyAndUser(companyId, userId) {
      const id = state.membershipsByCompanyUser.get(companyUserKey(companyId, userId));
      return id === undefined ? null : (state.memberships.get(id) ?? null);
    },
    async findByUserAndCompany(companyId, userId) {
      return memberships.findByCompanyAndUser(companyId, userId);
    },
    async findById(companyId, membershipId) {
      const membership = state.memberships.get(membershipId.value);
      return membership !== undefined && membership.companyId.equals(companyId) ? membership : null;
    },
    async insert(membership) {
      const key = companyUserKey(membership.companyId, membership.userId);
      const existingId = state.membershipsByCompanyUser.get(key);

      if (existingId !== undefined) {
        return { status: "alreadyExists", membership: state.memberships.get(existingId) };
      }

      state.memberships.set(membership.id.value, membership);
      state.membershipsByCompanyUser.set(key, membership.id.value);
      addToIndex(state.membershipsByCompany, membership.companyId.value, membership.id.value);
      addToIndex(state.membershipsByUser, membership.userId.value, membership.id.value);
      return { status: "inserted" };
    },
    async update(membership) {
      const previous = state.memberships.get(membership.id.value);

      if (previous === undefined) {
        throw new Error(`membership vanished: ${membership.id.value}`);
      }

      state.memberships.set(membership.id.value, membership);
    },
  };

  const roles = {
    async listByCompany(companyId) {
      const roleIdsInCompany = state.rolesByCompany.get(companyId.value) ?? new Set();
      return [...roleIdsInCompany].map((id) => state.roles.get(id)).filter(Boolean);
    },
    async findById(companyId, roleId) {
      const role = state.roles.get(roleId.value);
      return role !== undefined && role.companyId.equals(companyId) ? role : null;
    },
    async findByIds(companyId, roleIds) {
      const found = [];

      for (const roleId of roleIds) {
        const role = await roles.findById(companyId, roleId);

        if (role !== null) {
          found.push(role);
        }
      }

      return found;
    },
    async countMembers(companyId, roleId) {
      let count = 0;

      for (const membership of state.memberships.values()) {
        if (
          membership.companyId.equals(companyId) &&
          membership.roleIds.some((known) => known.equals(roleId))
        ) {
          count += 1;
        }
      }

      return count;
    },
    async insert(role) {
      state.roles.set(role.id.value, role);
      addToIndex(state.rolesByCompany, role.companyId.value, role.id.value);
    },
    async update(role) {
      state.roles.set(role.id.value, role);
    },
    async delete(companyId, roleId) {
      const role = await roles.findById(companyId, roleId);

      if (role !== null) {
        state.roles.delete(roleId.value);
        removeFromIndex(state.rolesByCompany, companyId.value, roleId.value);
      }
    },
  };

  const permissions = {
    async listStored() {
      return [...state.permissions.values()];
    },
    async apply(plan) {
      for (const insertion of plan.insert) {
        state.permissions.set(insertion.key, {
          key: insertion.key,
          status: "active",
          disableable: insertion.disableable,
          ...(insertion.replaces === undefined ? {} : { replaces: insertion.replaces }),
        });
      }

      for (const update of plan.update) {
        state.permissions.set(update.key, {
          key: update.key,
          status: "active",
          disableable: update.disableable,
          ...(update.replaces === undefined ? {} : { replaces: update.replaces }),
        });
      }

      for (const retired of plan.retire) {
        const row = state.permissions.get(retired);

        if (row !== undefined) {
          state.permissions.set(retired, { ...row, status: "retired" });
        }
      }
    },
  };

  const companyPermissions = {
    async listDisabled(companyId) {
      return [...(state.companyDisabled.get(companyId.value) ?? new Set())];
    },
    async disable(companyId, permissionKey) {
      const current = state.companyDisabled.get(companyId.value) ?? new Set();
      current.add(permissionKey.value);
      state.companyDisabled.set(companyId.value, current);
    },
    async enable(companyId, permissionKey) {
      state.companyDisabled.get(companyId.value)?.delete(permissionKey.value);
    },
  };

  const invitations = {
    async findById(companyId, invitationId) {
      const invitation = state.invitationsById.get(invitationId.value);
      return invitation !== undefined && invitation.companyId.equals(companyId) ? invitation : null;
    },
    async findByTokenHash(tokenHash) {
      return state.invitationsByToken.get(tokenHash) ?? null;
    },
    async findPendingByEmail(companyId, email) {
      return [...state.invitationsById.values()].filter(
        (invitation) =>
          invitation.companyId.equals(companyId) &&
          invitation.email.value === email.value &&
          invitation.status === "pending",
      );
    },
    async insert(invitation) {
      state.invitationsById.set(invitation.id.value, invitation);
      state.invitationsByToken.set(invitation.tokenHash, invitation);
    },
    async update(invitation) {
      state.invitationsById.set(invitation.id.value, invitation);
      state.invitationsByToken.set(invitation.tokenHash, invitation);
    },
  };

  const challenges = {
    async findByTokenHash(tokenHash, purpose) {
      return state.challenges.get(`${tokenHash}|${purpose}`) ?? null;
    },
    async insert(record) {
      state.challenges.set(`${record.challenge.tokenHash}|${record.challenge.purpose}`, record);
    },
    async consumeOnce(tokenHash, purpose, now) {
      const key = `${tokenHash}|${purpose}`;
      const record = state.challenges.get(key);

      if (record === undefined || record.challenge.isExpiredAt?.(now)) {
        return null;
      }

      state.challenges.delete(key);
      return record;
    },
    async deleteByUserAndPurpose(userId, purpose) {
      for (const [key, record] of state.challenges) {
        if (record.userId.equals(userId) && record.challenge.purpose === purpose) {
          state.challenges.delete(key);
        }
      }
    },
  };

  const companyUnitOfWork = {
    run: (work) => work(),
    runLocked: (companyId, work) => lockCompany(companyId.value, work),
  };
  const userUnitOfWork = {
    run: (work) => work(),
    runLocked: (userId, work) => lockUser(userId.value, work),
    runLockedWithCompanies(userId, companyIds, work) {
      const sorted = [...new Map(companyIds.map((id) => [id.value, id])).values()].toSorted(
        (left, right) => left.value.localeCompare(right.value),
      );
      const lockAll = (index) => {
        const companyId = sorted[index];

        if (companyId === undefined) {
          return lockUser(userId.value, work);
        }

        return lockCompany(companyId.value, () => lockAll(index + 1));
      };

      return lockAll(0);
    },
  };
  const permissionUnitOfWork = { run: (work) => work() };

  const seats = { maxUsers: async () => 100_000_000 };
  const seatUsage = {
    async countOccupied(companyId) {
      let count = 0;

      for (const membership of state.memberships.values()) {
        if (
          membership.companyId.equals(companyId) &&
          (membership.status === "active" || membership.status === "suspended")
        ) {
          count += 1;
        }
      }

      return count;
    },
  };
  const membershipExistence = {
    async existsByCompanyAndUser(companyId, userId) {
      return state.membershipsByCompanyUser.has(companyUserKey(companyId, userId));
    },
  };
  const pendingInvitations = {
    async countPendingByCompany(companyId, now) {
      let count = 0;

      for (const invitation of state.invitationsById.values()) {
        if (
          invitation.companyId.equals(companyId) &&
          invitation.status === "pending" &&
          invitation.expiresAt.getTime() > now.getTime()
        ) {
          count += 1;
        }
      }

      return count;
    },
  };
  const owners = {
    async ownerRoleId(companyId) {
      const roleIds = state.rolesByCompany.get(companyId.value) ?? new Set();

      for (const id of roleIds) {
        const role = state.roles.get(id);

        if (role?.isSystem === true && role.name === "Owner") {
          return role.id;
        }
      }

      throw new Error(`owner role not found for ${companyId.value}`);
    },
  };
  const maintenance = {
    async purgeEndedSessions() {
      return { scanned: 0, affected: 0 };
    },
  };

  const effectivePermissions = {
    async findByCompanyAndUser(companyId, userId) {
      state.effectivePermissionReads += 1;
      const membership = await memberships.findByCompanyAndUser(companyId, userId);

      if (membership === null) {
        return null;
      }

      const companyRoles = await roles.findByIds(companyId, membership.roleIds);
      const raw = new Set();

      for (const role of companyRoles) {
        for (const key of role.permissionKeys) {
          raw.add(key);
        }
      }

      const disabled = new Set(await companyPermissions.listDisabled(companyId));
      const effective = [];

      for (const key of raw) {
        const row = state.permissions.get(key);

        if (row?.status === "active" && !disabled.has(key)) {
          effective.push(key);
        }
      }

      return {
        membership,
        rolePermissionKeys: [...raw],
        effectivePermissionKeys: effective,
      };
    },
  };

  return {
    state,
    ports: {
      companies,
      users,
      credentials,
      sessions,
      memberships,
      roles,
      permissions,
      companyPermissions,
      invitations,
      challenges,
      companyUnitOfWork,
      userUnitOfWork,
      permissionUnitOfWork,
      seats,
      seatUsage,
      membershipExistence,
      pendingInvitations,
      owners,
      maintenance,
      hasher,
      tokens,
      ids,
      clock,
      effectivePermissions,
    },
  };
}
