import assert from "node:assert/strict";
import test from "node:test";

import { AddMember, Membership, PermissionCatalog, RemoveMember } from "../../dist/index.js";
import { createCompanyPermissionRepository } from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createBarrier,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  buildUser,
  createClock,
  createIdGenerator,
  createSessionRepository,
  createUserRepository,
} from "./fakes.mjs";
import { createRoleReader } from "./role-reader-fakes.mjs";
import {
  createPendingInvitationReader,
  createSeatLimitReader,
  createSeatUsageQueries,
} from "./seat-fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";
const OWNER_USER = "user-owner";
const OWNER_MEMBERSHIP = "membership-owner";

/**
 * El catalogo que el host registra (D28). Las claves que el actor debe tener tienen que estar aca o su
 * contexto efectivo queda vacio y cualquier entrega se rechaza por escalada (A2).
 */
const CATALOG = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "contability.entry.write" },
]);

/**
 * Una compania con su cupo y **su owner activo**: el alta pide un actor resuelto (A2), y el actor de
 * estas pruebas es el owner de la compania. Ocupa su asiento como cualquier otro, asi que los numeros
 * de cupo lo cuentan.
 *
 * `maxUsers` es lo que el host resuelve por el plan (D18) y `pending` son las invitaciones pendientes ya
 * emitidas, que reservan lugar desde que se emiten (S15, D19).
 */
function setup({ maxUsers = 10, memberships = [], pending = 0, barrier, roles, actor } = {}) {
  const journal = [];
  const owner = buildMembership({
    id: OWNER_MEMBERSHIP,
    userId: OWNER_USER,
    roleIds: [OWNER_ROLE],
  });
  const membershipRepository = createMembershipRepository([owner, ...memberships], { journal });
  const world = {
    journal,
    ids: createIdGenerator("id"),
    clock: createClock(),
    memberships: membershipRepository,
    membershipExistence: membershipRepository,
    sessions: createSessionRepository(),
    roles: createRoleReader(
      roles ?? [{ id: OWNER_ROLE }, { id: "r-member" }, { id: "r-accountant" }],
    ),
    companyPermissions: createCompanyPermissionRepository(),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })], { journal }),
    users: createUserRepository([
      buildUser({ id: OWNER_USER, email: "owner@example.com" }),
      buildUser({ id: "user-1", email: "user-one@example.com" }),
      buildUser({ id: "user-2", email: "user-two@example.com" }),
      buildUser({ id: "user-a", email: "user-a@example.com" }),
      buildUser({ id: "user-b", email: "user-b@example.com" }),
      buildUser({ id: "user-new", email: "new@example.com" }),
    ]),
    catalog: CATALOG,
    unitOfWork: createCompanyUnitOfWork({ journal, barrier }),
    seats: createSeatLimitReader(maxUsers, { journal }),
    seatUsage: createSeatUsageQueries(
      (companyId) =>
        membershipRepository.all().filter((m) => m.companyId.equals(companyId) && m.occupiesSeat)
          .length,
      { journal },
    ),
    invitations: createPendingInvitationReader(pending, { journal }),
    actor: actor ?? { companyId: COMPANY, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
  };

  world.add = (input = {}) =>
    AddMember.execute(
      world.memberships,
      world.membershipExistence,
      world.roles,
      world.seats,
      world.seatUsage,
      world.invitations,
      world.companyPermissions,
      world.catalog,
      world.companies,
      world.users,
      world.unitOfWork,
      world.ids,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        userId: "user-new",
        roleIds: ["r-member"],
        ...input,
        actor: Object.hasOwn(input, "actor") ? input.actor : world.actor,
      },
    );

  world.remove = (input = {}) =>
    RemoveMember.execute(
      world.memberships,
      world.sessions,
      world.companies,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        membershipId: "membership-2",
        ...input,
        actor: Object.hasOwn(input, "actor")
          ? input.actor
          : { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
      },
    );

  /** Los asientos ocupados hoy, contados como manda D19/D26. */
  world.seatsInUse = () =>
    world.memberships.all().filter((membership) => membership.occupiesSeat).length;

  return world;
}

function anActive(id, userId, roleIds = ["r-member"], status) {
  return buildMembership({ id, userId, roleIds, status });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("addMember inserts an active membership with the roles the caller passes", async () => {
  const world = setup();

  const { membership } = await world.add({ roleIds: ["r-member", "r-accountant"] });

  assert.ok(membership instanceof Membership);
  assert.equal(membership.id.value, world.ids.issued[0]);
  assert.equal(membership.companyId.value, COMPANY);
  assert.equal(membership.userId.value, "user-new");
  assert.equal(membership.status, "active");
  assert.ok(membership.occupiesSeat);
  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    ["r-member", "r-accountant"],
  );
  assert.equal(world.memberships.calls.insert, 1);
  assert.equal(world.memberships.size(), 2);
});

test("addMember resolves the actor and reads the seat limit inside the company lock", async () => {
  const world = setup();

  await world.add();

  // A2/D16: primero el bloqueo, despues el actor, despues `maxUsers` y el conteo. Contar antes de
  // bloquear —o resolver el actor antes— deja que dos altas simultaneas lean el mismo numero y entren
  // las dos, o que actue una membresia que ya no esta activa.
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.findByCompanyAndUser",
    "seat-limit.maxUsers",
    "seat-usage.countOccupied",
    "invitation.countPendingByCompany",
    "membership.existsByCompanyAndUser",
    "membership.insert",
    `unlock:${COMPANY}`,
  ]);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
  assert.equal(world.seats.calls.maxUsers, 1);
  assert.equal(world.invitations.calls.countPendingByCompany, 1);
  assert.equal(world.invitations.calls.now.length, 1);
});

test("addMember counts active and suspended memberships and pending invitations as seats", async () => {
  // D19/D26: una suspendida sigue ocupando lugar y una invitacion pendiente reserva el suyo desde que
  // se emite. El owner ocupa el primero; con 1 activa + 1 suspendida + 2 pendientes son 5 asientos.
  const world = setup({
    maxUsers: 6,
    memberships: [
      anActive("membership-1", "user-1", ["r-owner"]),
      anActive("membership-2", "user-2", ["r-member"], "suspended"),
    ],
    pending: 2,
  });

  await world.add();

  assert.equal(world.seatsInUse(), 4);
  assert.equal(world.memberships.size(), 4);
});

test("addMember refuses a company that already occupies all its seats", async () => {
  // Exactamente en el limite: el owner + 1 activa + 1 suspendida que ocupan cupo + 1 invitacion
  // pendiente con limite 4.
  const world = setup({
    maxUsers: 4,
    memberships: [
      anActive("membership-1", "user-1", ["r-owner"]),
      anActive("membership-2", "user-2", ["r-member"], "suspended"),
    ],
    pending: 1,
  });

  await rejectsWith(world.add(), "SeatLimitReachedError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.memberships.size(), 3);
});

test("addMember accepts the seat just below the limit and refuses the one over it", async () => {
  const below = setup({ maxUsers: 5, pending: 3 });

  await below.add();
  assert.equal(below.memberships.size(), 2);

  const atTheLimit = setup({ maxUsers: 3, pending: 3 });

  await rejectsWith(atTheLimit.add(), "SeatLimitReachedError");
  assert.equal(atTheLimit.memberships.size(), 1);
});

test("addMember names the seat limit and never the plan", async () => {
  const world = setup({ maxUsers: 7, pending: 7 });

  // El plan es del host (D18): el motor conoce un numero y lo dice, pero no nombra ni interpreta el
  // plan, el estado de la suscripcion ni el proveedor de pagos (S3, S4, D5).
  await assert.rejects(world.add(), (error) => {
    assert.equal(error.name, "SeatLimitReachedError");
    assert.match(error.message, /7/);
    assert.doesNotMatch(error.message, /plan|subscription|billing/i);
    return true;
  });
});

test("addMember refuses a company whose limit is zero", async () => {
  // El host puede responder cero (D18) y el motor no interpreta ese cero: es un cupo sin lugares.
  const world = setup({ maxUsers: 0 });

  await rejectsWith(world.add(), "SeatLimitReachedError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember refuses a role that is not in the company and writes nothing", async () => {
  const world = setup();

  await rejectsWith(world.add({ roleIds: ["r-member", "r-unknown"] }), "RoleNotFoundError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.memberships.size(), 1);
});

test("addMember refuses a role with the same id from another company", async () => {
  const world = setup({ roles: [{ id: "r-member", companyId: "company-2" }] });

  await rejectsWith(world.add(), "RoleNotFoundError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember maps a raced existing membership outcome", async () => {
  const world = setup();
  const existing = anActive("membership-existing", "user-new");
  world.memberships = {
    ...world.memberships,
    async insert() {
      return { status: "alreadyExists", membership: existing };
    },
  };

  await rejectsWith(world.add(), "MembershipAlreadyExistsError");
});

test("addMember refuses a user who already has a membership in the company", async () => {
  const world = setup({ memberships: [anActive("membership-1", "user-new")] });

  await rejectsWith(world.add(), "MembershipAlreadyExistsError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.memberships.size(), 2);
});

test("addMember refuses a user whose membership in the company was removed", async () => {
  // El unico `membership(company_id, user_id)` de D35 no distingue estados: la fila de una baja sigue
  // ahi (D41 conserva el historial) y una segunda alta la violaria. Reactivar es otra operacion.
  const world = setup({
    memberships: [anActive("membership-1", "user-new", ["r-member"], "removed")],
  });

  await rejectsWith(world.add(), "MembershipAlreadyExistsError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember holds the seat limit when two adds run at the same time", async () => {
  // D16: con una plaza libre, dos altas simultaneas no pueden entrar las dos. La barrera pone las dos
  // operaciones en vuelo antes de que ninguna tome el bloqueo y la cola del bloqueo decide el orden:
  // determinista, sin `sleep` (L11).
  const world = setup({
    maxUsers: 3,
    memberships: [anActive("membership-1", "user-1", ["r-owner"])],
    barrier: createBarrier(2),
  });

  const outcomes = await Promise.allSettled([
    world.add({ userId: "user-a" }),
    world.add({ userId: "user-b" }),
  ]);
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, "SeatLimitReachedError");
  assert.equal(world.memberships.size(), 3);
  assert.equal(world.seatsInUse(), 3);
  assert.equal(world.unitOfWork.calls.runLocked, 2);
});

test("addMember takes the seat that a definitive removal freed", async () => {
  // El par de D26: suspender no libera el asiento que la baja definitiva si libera. Con el cupo lleno
  // el alta se rechaza hasta que la baja ocurre, y entonces entra.
  const world = setup({
    maxUsers: 3,
    memberships: [
      anActive("membership-1", "user-1", ["r-owner"]),
      anActive("membership-2", "user-2"),
    ],
  });

  await rejectsWith(world.add({ userId: "user-new" }), "SeatLimitReachedError");

  await world.remove();

  await world.add({ userId: "user-new" });

  assert.equal(world.seatsInUse(), 3);
  assert.equal(world.memberships.byId("membership-2").status, "removed");
});

test("addMember refuses a role that grants a key the actor does not have", async () => {
  const world = setup({
    roles: [
      { id: OWNER_ROLE, permissionKeys: ["inventory.stock.read"] },
      { id: "r-member" },
      { id: "r-wide", permissionKeys: ["inventory.stock.read", "contability.entry.write"] },
    ],
  });

  // A2/D23: el alta es uno de los caminos que concede privilegios, no solo `AssignRole`.
  await rejectsWith(world.add({ roleIds: ["r-wide"] }), "RoleEscalationDeniedError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember refuses to hand out the ownership role from a membership that is not an owner", async () => {
  const world = setup({
    memberships: [anActive("membership-1", "user-1", ["r-member"])],
    actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
    roles: [{ id: OWNER_ROLE, permissionKeys: [] }, { id: "r-member" }],
  });

  // A3: el conjunto de claves no decide el ownership. Este actor alcanza al rol `owner` —los dos estan
  // vacios— y sin embargo no lo entrega.
  await rejectsWith(world.add({ roleIds: [OWNER_ROLE] }), "OwnershipGrantRequiresOwnerError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember lets an active owner hand out the ownership role", async () => {
  const world = setup();

  // Control positivo de A3: el mismo rol, el mismo destino y la misma llamada entran cuando quien da el
  // alta es un owner activo.
  const { membership } = await world.add({ roleIds: [OWNER_ROLE, "r-member"] });

  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    [OWNER_ROLE, "r-member"],
  );
});

test("addMember refuses a missing actor context", async () => {
  const world = setup();

  // A2: sin actor no hay alta. El host conserva su guard HTTP, pero el core no depende de el.
  await rejectsWith(world.add({ actor: undefined }), "ActorContextRequiredError");
  await rejectsWith(world.add({ actor: null }), "ActorContextRequiredError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember refuses an actor whose membership is not active", async () => {
  const world = setup({
    memberships: [anActive("membership-1", "user-1", ["r-owner"], "suspended")],
    actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
  });

  // L15: una membresia suspendida no actua, ni siquiera con el rol `owner` asignado.
  await rejectsWith(world.add(), "ActorMembershipInactiveError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember refuses an actor context of another company", async () => {
  const world = setup({
    actor: { companyId: "company-2", userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
  });

  await rejectsWith(world.add(), "ActorCompanyMismatchError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember refuses an actor membership id that is not the one of the actor", async () => {
  const world = setup({
    memberships: [anActive("membership-1", "user-1", ["r-member"])],
    actor: { companyId: COMPANY, userId: OWNER_USER, membershipId: "membership-1" },
  });

  await rejectsWith(world.add(), "ActorMembershipNotFoundError");
  assert.equal(world.memberships.calls.insert, 0);
});
