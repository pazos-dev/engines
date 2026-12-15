import {
  AssignRole,
  CreateRole,
  DeleteRole,
  DisablePermission,
  EnablePermission,
  PermissionCatalog,
  RevokeRole,
  UpdateRolePermissions,
} from "../../dist/index.js";
import {
  buildRole,
  createCompanyPermissionRepository,
  createRoleRepository,
} from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { buildUser, createClock, createIdGenerator, createUserRepository } from "./fakes.mjs";

/**
 * El mundo de la segunda mitad de T11: dos companias, un catalogo que el host registra, un owner, un
 * admin y un par de roles propios.
 *
 * Vive aparte de los tres archivos de prueba porque los tres necesitan el mismo mundo, y porque la
 * guarda anti-escalada (D23) solo se puede probar con dos actores que no tienen los mismos permisos.
 * Los dobles son funcionales (D9): no hay mocks.
 */

export const COMPANY = "c-1";
export const OTHER_COMPANY = "c-2";

export const OWNER_ROLE = "r-owner";
export const ADMIN_ROLE = "r-admin";
export const WIDE_ROLE = "r-wide";
export const READER_ROLE = "r-reader";

/** Los actores: el owner de `m-1` tiene todo; el admin de `m-2` no. */
export const OWNER_USER = "user-1";
export const ADMIN_USER = "user-2";

export const CATALOG = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "inventory.stock.transfer" },
  { key: "contability.entry.write" },
  // D21: la clave con la que la compania revierte sus propias decisiones no se puede desactivar.
  { key: "identity.role.manage", disableable: false },
]);

const OWNER_KEYS = [
  "contability.entry.write",
  "identity.role.manage",
  "inventory.stock.read",
  "inventory.stock.transfer",
];

const ADMIN_KEYS = ["identity.role.manage", "inventory.stock.read"];

export function standardRoles() {
  return [
    // El rol base lo siembra el motor y el inquilino no lo edita (D17).
    buildRole({
      id: OWNER_ROLE,
      companyId: COMPANY,
      name: "owner",
      isSystem: true,
      permissionKeys: OWNER_KEYS,
    }),
    buildRole({ id: ADMIN_ROLE, companyId: COMPANY, name: "admin", permissionKeys: ADMIN_KEYS }),
    // Un rol propio que excede al admin: es el que prueba la negativa de D23.
    buildRole({
      id: WIDE_ROLE,
      companyId: COMPANY,
      name: "contador",
      permissionKeys: ["contability.entry.write", "inventory.stock.read"],
    }),
    // Un rol dentro del conjunto del admin, sin nadie asignado.
    buildRole({
      id: READER_ROLE,
      companyId: COMPANY,
      name: "reader",
      permissionKeys: ["inventory.stock.read"],
    }),
  ];
}

export function standardMemberships() {
  return [
    buildMembership({ id: "m-1", companyId: COMPANY, userId: OWNER_USER, roleIds: [OWNER_ROLE] }),
    buildMembership({ id: "m-2", companyId: COMPANY, userId: ADMIN_USER, roleIds: [ADMIN_ROLE] }),
    // `r-reader` queda sin nadie asignado: es el rol que se puede borrar (S16, D20).
  ];
}

/**
 * La entrada de actor que arma el host: los tres ids, **resueltos del mundo** (A2).
 *
 * El `userId` no se inventa: sale de la membresia que el mundo tiene. Es lo que el host hace con la
 * sesion, y por eso una prueba no puede "declarar" un actor que no existe sin que el caso de uso lo
 * rechace al resolverlo.
 */
export function actorOf(memberships, userId, companyId = COMPANY) {
  const membership = memberships.find(
    (known) => known.companyId.value === companyId && known.userId.value === userId,
  );

  return {
    companyId,
    userId,
    membershipId: membership?.id.value ?? `m-${userId}`,
  };
}

/**
 * El mundo con los puertos ya cableados y una llamada por caso de uso, con entradas por defecto que
 * cada prueba ajusta.
 *
 * El owner (`user-1`) es el actor por defecto: editar, asignar y quitar piden un actor resuelto, y la
 * guarda de D23 necesita uno con permisos de verdad leidos de sus roles.
 *
 * Los ayudantes siguen aceptando `actorUserId` —el azucar de las pruebas que solo cambian de actor— y
 * ademas un `actor` completo para las que necesitan un contexto roto a proposito (A2).
 */
export function aWorld({
  roles = standardRoles(),
  memberships = standardMemberships(),
  disabled = [],
  audit,
} = {}) {
  const journal = [];
  const membershipRepository = createMembershipRepository(memberships, { journal });
  const roleRepository = createRoleRepository(roles, { memberships: membershipRepository });
  const companyPermissions = createCompanyPermissionRepository(disabled);
  const companies = createCompanyRepository([
    buildCompany({ id: COMPANY }),
    buildCompany({ id: OTHER_COMPANY, name: "Other", slug: "other" }),
  ]);
  const users = createUserRepository([
    buildUser({ id: OWNER_USER, email: "owner@example.com" }),
    buildUser({ id: ADMIN_USER, email: "admin@example.com" }),
    buildUser({ id: "user-8", email: "user-eight@example.com" }),
    buildUser({ id: "user-9", email: "user-nine@example.com" }),
  ]);
  const unitOfWork = createCompanyUnitOfWork({ journal });
  const ids = createIdGenerator("role");
  const clock = createClock();

  const world = {
    ids,
    clock,
    journal,
    audit,
    roles: roleRepository,
    memberships: membershipRepository,
    companyPermissions,
    companies,
    users,
    unitOfWork,
    actor: (userId = OWNER_USER, companyId = COMPANY) => actorOf(memberships, userId, companyId),
  };

  // `actor` presente se respeta tal cual —incluso `null`, que es la ausencia que A2 rechaza—; recien
  // ausente se resuelve del mundo, que es lo que el host haria con la sesion.
  const actorFor = (input, actorUserId, companyId) =>
    Object.hasOwn(input, "actor") ? input.actor : actorOf(memberships, actorUserId, companyId);

  world.create = async ({ actorUserId = OWNER_USER, companyId = COMPANY, ...input } = {}) =>
    CreateRole.execute(
      roleRepository,
      membershipRepository,
      companyPermissions,
      CATALOG,
      companies,
      users,
      unitOfWork,
      ids,
      clock,
      {
        companyId,
        name: "Contador",
        permissionKeys: ["inventory.stock.read"],
        ...input,
        actor: actorFor(input, actorUserId, companyId),
      },
      world.audit,
    );

  world.update = async ({
    actorUserId = OWNER_USER,
    companyId = COMPANY,
    roleId = ADMIN_ROLE,
    ...input
  } = {}) =>
    UpdateRolePermissions.execute(
      roleRepository,
      membershipRepository,
      companyPermissions,
      CATALOG,
      companies,
      users,
      unitOfWork,
      clock,
      {
        companyId,
        roleId,
        ownerRoleId: OWNER_ROLE,
        permissionKeys: ["inventory.stock.read"],
        ...input,
        actor: actorFor(input, actorUserId, companyId),
      },
      world.audit,
    );

  world.remove = async ({
    actorUserId = OWNER_USER,
    companyId = COMPANY,
    roleId = READER_ROLE,
    ...input
  } = {}) =>
    DeleteRole.execute(
      roleRepository,
      membershipRepository,
      companyPermissions,
      CATALOG,
      companies,
      users,
      unitOfWork,
      clock,
      {
        companyId,
        roleId,
        ownerRoleId: OWNER_ROLE,
        ...input,
        actor: actorFor(input, actorUserId, companyId),
      },
      world.audit,
    );

  world.assign = async ({
    actorUserId = OWNER_USER,
    companyId = COMPANY,
    membershipId = "m-2",
    roleId = READER_ROLE,
    ...input
  } = {}) =>
    AssignRole.execute(
      roleRepository,
      membershipRepository,
      companyPermissions,
      CATALOG,
      companies,
      users,
      unitOfWork,
      clock,
      {
        companyId,
        membershipId,
        roleId,
        ownerRoleId: OWNER_ROLE,
        ...input,
        actor: actorFor(input, actorUserId, companyId),
      },
      world.audit,
    );

  world.revoke = async ({
    actorUserId = OWNER_USER,
    companyId = COMPANY,
    membershipId = "m-2",
    roleId = ADMIN_ROLE,
    ...input
  } = {}) =>
    RevokeRole.execute(
      roleRepository,
      membershipRepository,
      companyPermissions,
      CATALOG,
      companies,
      users,
      unitOfWork,
      clock,
      {
        companyId,
        membershipId,
        roleId,
        ownerRoleId: OWNER_ROLE,
        ...input,
        actor: actorFor(input, actorUserId, companyId),
      },
      world.audit,
    );

  world.disable = async ({ actorUserId = OWNER_USER, companyId = COMPANY, ...input } = {}) =>
    DisablePermission.execute(
      companyPermissions,
      membershipRepository,
      roleRepository,
      CATALOG,
      companies,
      users,
      unitOfWork,
      clock,
      {
        companyId,
        permissionKey: "inventory.stock.transfer",
        ...input,
        actor: actorFor(input, actorUserId, companyId),
      },
      world.audit,
    );

  world.enable = async ({ actorUserId = OWNER_USER, companyId = COMPANY, ...input } = {}) =>
    EnablePermission.execute(
      companyPermissions,
      membershipRepository,
      roleRepository,
      CATALOG,
      companies,
      users,
      unitOfWork,
      clock,
      {
        companyId,
        permissionKey: "inventory.stock.transfer",
        ...input,
        actor: actorFor(input, actorUserId, companyId),
      },
      world.audit,
    );

  return world;
}

/** Un rol que los dos actores tienen, para pruebas de nombres y de compania. */
export function aCompanyRole(companyId, name, permissionKeys = ["inventory.stock.read"]) {
  return buildRole({ id: `${companyId}-${name}`, companyId, name, permissionKeys });
}
