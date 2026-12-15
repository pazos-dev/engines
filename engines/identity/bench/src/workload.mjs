import { CompanyId, readCompanySeats } from "@pazos-dev/identity-core";

import { PASSWORD, ROLE_SEEDS } from "./catalog.mjs";

const ROLE_KEYS = Object.fromEntries(
  ROLE_SEEDS.map((seed) => [seed.name.toLowerCase(), seed.permissionKeys]),
);

class LeasePool {
  constructor(size) {
    this.free = Array.from({ length: size }, (_, index) => index);
    this.waiters = [];
  }

  acquire() {
    const index = this.free.pop();

    if (index !== undefined) {
      return Promise.resolve(index);
    }

    return new Promise((resolve) => this.waiters.push(resolve));
  }

  release(index) {
    const waiter = this.waiters.shift();

    if (waiter === undefined) {
      this.free.push(index);
    } else {
      waiter(index);
    }
  }
}

// El workload es el mismo para los tres modos: solo cambia el engine y los puertos que lo
// sostienen. Cada operacion consume un indice de llamada unico por operacion (driver lo asigna) y
// resuelve su objetivo del plan de siembra; las operaciones de un solo uso fallan en voz alta si la
// corrida pide mas objetivos de los sembrados.
export function createWorkload({ engine, ports, plan, instanceIndex }) {
  const { companies, users, spares, sessions, invitations } = plan;
  const refreshTokens = sessions.refresh.map((session) => session.token);
  const refreshLease = new LeasePool(Math.max(1, refreshTokens.length));
  const regularCount = users.length - companies.length;

  function freshEmail(prefix, opIndex) {
    return `${prefix}-${plan.tag}-${instanceIndex}-${opIndex}@bench.example`;
  }

  function userAt(index) {
    return users[index % users.length];
  }

  function companyAt(index) {
    return companies[index % companies.length];
  }

  const operations = {
    async register(opIndex) {
      const result = await engine.register({
        email: freshEmail("new", opIndex),
        password: PASSWORD,
      });

      if (result.status !== "registered") {
        throw new Error(`register returned ${result.status} for a fresh email`);
      }
    },

    async login(opIndex) {
      const user = userAt(opIndex);
      await engine.login({
        email: user.email,
        password: PASSWORD,
        companyId: user.companyId,
        deviceLabel: "bench",
      });
    },

    async "validate-session"(opIndex) {
      const session = sessions.validate[opIndex % sessions.validate.length];
      await engine.validateCompanyContext({
        token: session.token,
        companyId: session.companyId,
      });
    },

    async refresh() {
      const index = await refreshLease.acquire();

      try {
        const result = await engine.refresh({ token: refreshTokens[index] });
        refreshTokens[index] = result.token;
      } finally {
        refreshLease.release(index);
      }
    },

    async "effective-permissions"(opIndex) {
      const user = userAt(opIndex);
      await engine.getEffectivePermissions({ companyId: user.companyId, userId: user.id });
    },

    async "create-company"(opIndex) {
      const owner = userAt(opIndex);
      await engine.createCompany({
        name: `Bench Created ${instanceIndex}-${opIndex}`,
        slug: `bench-${plan.tag}-c-${instanceIndex}-${opIndex}`,
        ownerUserId: owner.id,
        roles: [
          { name: "Owner", isSystem: true, isOwner: true, permissionKeys: ROLE_KEYS.owner },
          { name: "Admin", isSystem: true, permissionKeys: ROLE_KEYS.admin },
          { name: "Member", permissionKeys: ROLE_KEYS.member },
        ],
      });
    },

    async "add-member"(opIndex) {
      if (spares.length === 0) {
        throw new Error("add-member necesita --spares > 0");
      }

      const spare = spares[opIndex % spares.length];
      const company = companyAt(Math.floor(opIndex / spares.length));
      await engine.addMember({
        companyId: company.id,
        ownerRoleId: company.roles.owner.id,
        userId: spare.id,
        roleIds: [company.roles.member.id],
        actor: {
          companyId: company.id,
          userId: company.ownerUserId,
          membershipId: company.ownerMembershipId,
        },
      });
    },

    async "assign-role"(opIndex) {
      if (regularCount <= 0) {
        throw new Error("assign-role necesita al menos un miembro que no sea owner");
      }

      const target = users[companies.length + (opIndex % regularCount)];
      const company = companies[target.companyIndex];
      await engine.assignRole({
        companyId: company.id,
        membershipId: target.membershipId,
        roleId: company.roles.admin.id,
        ownerRoleId: company.roles.owner.id,
        actor: {
          companyId: company.id,
          userId: company.ownerUserId,
          membershipId: company.ownerMembershipId,
        },
      });
    },

    async "invite-member"(opIndex) {
      const company = companyAt(opIndex);
      await engine.inviteMember({
        companyId: company.id,
        ownerRoleId: company.roles.owner.id,
        email: freshEmail("newinvite", opIndex),
        roleIds: [company.roles.member.id],
        actor: {
          companyId: company.id,
          userId: company.ownerUserId,
          membershipId: company.ownerMembershipId,
        },
      });
    },

    async "accept-invitation"(opIndex) {
      if (opIndex >= invitations.length) {
        throw new Error(
          `accept-invitation agoto las ${invitations.length} invitaciones sembradas; ` +
            "subir --invitations o bajar --iterations",
        );
      }

      await engine.acceptInvitation({ token: invitations[opIndex].token });
    },

    async "seat-calculation"(opIndex) {
      const company = companyAt(opIndex);
      await readCompanySeats(
        ports.seats,
        ports.seatUsage,
        ports.pendingInvitations,
        new CompanyId(company.id),
        ports.clock.now(),
      );
    },

    async "revoke-session"(opIndex) {
      const seeded = sessions.revoke;

      if (opIndex >= seeded.length) {
        throw new Error(
          `revoke-session agoto las ${seeded.length} sesiones sembradas; ` +
            "subir --revocations o bajar --iterations",
        );
      }

      const session = seeded[opIndex];
      await engine.revokeSession({
        actorUserId: session.userId,
        sessionId: session.id,
      });
    },
  };

  return { operations };
}
