import {
  AcceptInvitation,
  CompanyId,
  Email,
  Invitation,
  InvitationId,
  InviteMember,
  PermissionCatalog,
  ResendInvitation,
  RevokeInvitation,
  RoleId,
  User,
  UserId,
} from "../../dist/index.js";
import { createCompanyPermissionRepository } from "./authorization-fakes.mjs";
import { createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  createClock,
  createIdGenerator,
  createTokenGenerator,
  createUserRepository,
} from "./fakes.mjs";
import { createRoleReader } from "./role-reader-fakes.mjs";
import {
  createPendingInvitationReader,
  createSeatLimitReader,
  createSeatUsageQueries,
} from "./seat-fakes.mjs";

/**
 * El mundo de las invitaciones (D9): dobles funcionales de los puertos, ninguno nuevo de tecnica.
 *
 * Vive aparte por el mismo motivo que `company-fakes.mjs` y `seat-fakes.mjs`: el tope de lineas que
 * mira el linter. Lo que si agrega es el cableado que hace observable D19/S15 —el conteo de
 * pendientes sale del **mismo** repositorio de invitaciones, asi que revocar libera el lugar de
 * verdad y no porque un doble diga que si—.
 *
 * La compania arranca con su owner activo porque invitar pide un actor resuelto (A2): el actor de
 * estas pruebas es ese owner. La membresia ocupa su asiento como cualquier otra, y por eso los
 * numeros de cupo la cuentan.
 */

export const COMPANY = "company-1";
export const INVITED = "invited@example.com";
export const INVITED_TOKEN = "token-invited";
export const OWNER_ROLE = "r-owner";
export const OWNER_USER = "user-owner";
export const OWNER_MEMBERSHIP = "membership-owner";

/** Una invitacion armada por el dominio, con hash que cae dentro de la forma que exige el agregado. */
export function buildInvitation({
  id = "invitation-1",
  companyId = COMPANY,
  email = INVITED,
  roleIds = ["r-member"],
  status,
  expiresAt = new Date("2024-05-08T00:00:00.000Z"),
  tokenHash = "a".repeat(64),
  invitedByUserId,
  acceptedAt,
  revokedAt,
} = {}) {
  return new Invitation({
    id: new InvitationId(id),
    companyId: new CompanyId(companyId),
    email: new Email(email),
    roleIds: roleIds.map((roleId) => new RoleId(roleId)),
    status,
    expiresAt,
    tokenHash,
    ...(invitedByUserId === undefined ? {} : { invitedByUserId: new UserId(invitedByUserId) }),
    ...(acceptedAt === undefined ? {} : { acceptedAt }),
    ...(revokedAt === undefined ? {} : { revokedAt }),
  });
}

/**
 * Invitaciones en memoria, con las dos lecturas que el adaptador va a tener: por id **y compania**
 * (los ids no son globales, L15) y por hash de token.
 *
 * `findByTokenHash` devuelve la fila **tal como esta** —pendiente, aceptada, revocada o vencida—
 * porque quien decide si todavia sirve es el agregado, que es el que tiene la regla del borde del
 * tiempo y la del unico uso. Filtrar aca por `pending` convertiria un vencimiento en "no existe".
 *
 * `seed` es la unica entrada que no cuenta ni escribe en el journal: es un fixture, no un
 * comportamiento del caso de uso, y asi la prueba puede armar una invitacion ya emitida —con su
 * token en claro— sin ensuciar el orden que se afirma.
 */
export function createInvitationRepository(initial = [], { journal } = {}) {
  const items = new Map(initial.map((invitation) => [invitation.id.value, invitation]));
  const calls = { findById: 0, findByTokenHash: 0, findPendingByEmail: 0, insert: 0, update: 0 };
  const note = (entry) => journal?.push(entry);

  return {
    calls,
    size: () => items.size,
    all: () => [...items.values()],
    byId: (value) => items.get(typeof value === "string" ? value : value.value) ?? null,
    /** Los asientos reservados hoy: la invitacion pendiente ocupa lugar mientras no venza (S15, D19, S7). */
    pendingCount: (companyId, now) =>
      [...items.values()].filter(
        (invitation) =>
          invitation.companyId.value ===
            (typeof companyId === "string" ? companyId : companyId.value) &&
          invitation.occupiesSeat &&
          (now === undefined || !invitation.isExpiredAt(now)),
      ).length,
    pending: () => [...items.values()].filter((invitation) => invitation.occupiesSeat),
    seed(invitation) {
      items.set(invitation.id.value, invitation);
      return invitation;
    },
    async findById(companyId, invitationId) {
      calls.findById += 1;
      note("invitation.findById");
      const invitation = items.get(invitationId.value);

      return invitation !== undefined && invitation.companyId.value === companyId.value
        ? invitation
        : null;
    },
    async findByTokenHash(tokenHash) {
      calls.findByTokenHash += 1;
      note("invitation.findByTokenHash");

      return [...items.values()].find((invitation) => invitation.tokenHash === tokenHash) ?? null;
    },
    async findPendingByEmail(companyId, email) {
      calls.findPendingByEmail += 1;
      note("invitation.findPendingByEmail");

      return [...items.values()].filter(
        (invitation) =>
          invitation.companyId.value === companyId.value &&
          invitation.email.value === email.value &&
          invitation.status === "pending",
      );
    },
    async insert(invitation) {
      calls.insert += 1;
      note("invitation.insert");
      items.set(invitation.id.value, invitation);
    },
    async update(invitation) {
      calls.update += 1;
      note("invitation.update");

      if (!items.has(invitation.id.value)) {
        return;
      }

      items.set(invitation.id.value, invitation);
    },
  };
}

/** Un usuario armado por el dominio: el que ya existe cuando llega una invitacion a su correo (D40). */
export function buildUser({ id = "user-1", email = INVITED, status, emailVerifiedAt } = {}) {
  return new User({ id: new UserId(id), email: new Email(email), status, emailVerifiedAt });
}

/**
 * El mundo completo: cupo, membresias, invitaciones, usuarios, desafios y la unidad de trabajo
 * bloqueada por compania.
 *
 * El conteo de pendientes se cablea contra el repositorio de invitaciones de verdad, asi que
 * invitar reserva, revocar libera y reenviar no mueve el numero sin que ninguna prueba lo simule.
 */
export function createInvitationWorld({
  maxUsers = 10,
  memberships = [],
  invitations = [],
  users = [],
  roles,
  now,
  barrier,
  actor,
  audit,
  idempotencyStore,
  companies = [
    buildCompany({ id: COMPANY }),
    buildCompany({ id: "company-2", name: "Other", slug: "other" }),
  ],
} = {}) {
  const journal = [];
  const clock = createClock(now);
  const owner = buildMembership({
    id: OWNER_MEMBERSHIP,
    userId: OWNER_USER,
    roleIds: [OWNER_ROLE],
  });
  const catalog = new PermissionCatalog([
    { key: "inventory.stock.read" },
    { key: "contability.entry.write" },
  ]);

  const membershipRepository = createMembershipRepository([owner, ...memberships], { journal });
  const defaultUsers = [
    buildUser({ id: OWNER_USER, email: "owner@example.com" }),
    buildUser({ id: "user-1", email: "user-one@example.com" }),
    buildUser({ id: "user-2", email: "user-two@example.com" }),
    buildUser({ id: "user-3", email: "user-three@example.com" }),
  ];
  const byId = new Map(defaultUsers.map((user) => [user.id.value, user]));

  for (const user of users) {
    byId.set(user.id.value, user);
  }

  const allUsers = [...byId.values()];
  const world = {
    journal,
    clock,
    audit,
    idempotencyStore,
    ids: createIdGenerator("id"),
    tokens: createTokenGenerator(),
    catalog,
    companies: createCompanyRepository(companies, { journal }),
    users: createUserRepository(allUsers),
    memberships: membershipRepository,
    membershipExistence: membershipRepository,
    roles: createRoleReader(
      roles ?? [{ id: OWNER_ROLE }, { id: "r-member" }, { id: "r-accountant" }],
    ),
    companyPermissions: createCompanyPermissionRepository(),
    owners: { ownerRoleId: async () => new RoleId(OWNER_ROLE) },
    invitations: createInvitationRepository(invitations, { journal }),
    challenges: createIdentityChallengeRepository(),
    seats: createSeatLimitReader(maxUsers, { journal }),
    seatUsage: createSeatUsageQueries(
      (companyId) =>
        membershipRepository.all().filter((m) => m.companyId.equals(companyId) && m.occupiesSeat)
          .length,
      { journal },
    ),
    unitOfWork: createCompanyUnitOfWork({ journal, barrier }),
    actor: actor ?? { companyId: COMPANY, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
  };

  world.pendingInvitations = createPendingInvitationReader(
    (companyId, at) => world.invitations.pendingCount(companyId, at),
    { journal },
  );

  world.invite = (input = {}) =>
    InviteMember.execute(
      world.memberships,
      world.roles,
      world.seats,
      world.seatUsage,
      world.pendingInvitations,
      world.invitations,
      world.companyPermissions,
      world.catalog,
      world.companies,
      world.users,
      world.unitOfWork,
      world.tokens,
      world.ids,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        email: INVITED,
        roleIds: ["r-member"],
        ...input,
        actor: Object.hasOwn(input, "actor") ? input.actor : world.actor,
      },
      world.audit,
      world.idempotencyStore,
    );

  world.resend = (input = {}) =>
    ResendInvitation.execute(
      world.memberships,
      world.roles,
      world.invitations,
      world.companyPermissions,
      world.catalog,
      world.companies,
      world.users,
      world.unitOfWork,
      world.tokens,
      world.ids,
      world.clock,
      {
        companyId: COMPANY,
        invitationId: "invitation-1",
        ownerRoleId: OWNER_ROLE,
        ...input,
        actor: Object.hasOwn(input, "actor") ? input.actor : world.actor,
      },
      world.audit,
    );

  world.revoke = (input = {}) =>
    RevokeInvitation.execute(
      world.memberships,
      world.roles,
      world.invitations,
      world.companyPermissions,
      world.catalog,
      world.companies,
      world.users,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        invitationId: "invitation-1",
        ...input,
        actor: Object.hasOwn(input, "actor") ? input.actor : world.actor,
      },
      world.audit,
    );

  world.accept = (input = {}) =>
    AcceptInvitation.execute(
      world.users,
      world.memberships,
      world.membershipExistence,
      world.roles,
      world.owners,
      world.companies,
      world.invitations,
      world.challenges,
      world.companyPermissions,
      world.catalog,
      world.unitOfWork,
      world.tokens,
      world.ids,
      world.clock,
      { token: INVITED_TOKEN, ...input },
      world.audit,
      world.idempotencyStore,
    );

  /** Una invitacion ya emitida, con su token en claro, sin pasar por el caso de uso. */
  world.seedInvitation = async (props = {}, token = INVITED_TOKEN) =>
    world.invitations.seed(
      buildInvitation({ ...props, tokenHash: await world.tokens.hash(token) }),
    );

  world.seatsInUse = () =>
    world.memberships.all().filter((membership) => membership.occupiesSeat).length;

  return world;
}
