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
  buildMembership,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { createClock, createIdGenerator } from "./fakes.mjs";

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
 * El mundo con los puertos ya cableados y una llamada por caso de uso, con entradas por defecto que
 * cada prueba ajusta.
 *
 * El owner (`user-1`) es el actor por defecto: editar, asignar y quitar piden un actor, y la guarda
 * de D23 necesita uno con permisos resueltos de verdad.
 */
export function aWorld({
  roles = standardRoles(),
  memberships = standardMemberships(),
  disabled = [],
  barrier,
} = {}) {
  const journal = [];
  const membershipRepository = createMembershipRepository(memberships, { journal });
  const roleRepository = createRoleRepository(roles, { memberships: membershipRepository });
  const companyPermissions = createCompanyPermissionRepository(disabled);
  const unitOfWork = createCompanyUnitOfWork({ journal, barrier });
  const ids = createIdGenerator("role");
  const clock = createClock();

  return {
    ids,
    clock,
    journal,
    roles: roleRepository,
    memberships: membershipRepository,
    companyPermissions,
    unitOfWork,
    create: (input = {}) =>
      CreateRole.execute(roleRepository, CATALOG, ids, {
        companyId: COMPANY,
        name: "Contador",
        permissionKeys: ["inventory.stock.read"],
        ...input,
      }),
    update: (input = {}) =>
      UpdateRolePermissions.execute(
        roleRepository,
        membershipRepository,
        companyPermissions,
        CATALOG,
        clock,
        {
          companyId: COMPANY,
          roleId: ADMIN_ROLE,
          actorUserId: OWNER_USER,
          permissionKeys: ["inventory.stock.read"],
          ...input,
        },
      ),
    remove: (input = {}) =>
      DeleteRole.execute(roleRepository, { companyId: COMPANY, roleId: READER_ROLE, ...input }),
    assign: (input = {}) =>
      AssignRole.execute(
        roleRepository,
        membershipRepository,
        companyPermissions,
        CATALOG,
        unitOfWork,
        clock,
        {
          companyId: COMPANY,
          membershipId: "m-2",
          roleId: READER_ROLE,
          actorUserId: OWNER_USER,
          ...input,
        },
      ),
    revoke: (input = {}) =>
      RevokeRole.execute(
        roleRepository,
        membershipRepository,
        companyPermissions,
        CATALOG,
        unitOfWork,
        {
          companyId: COMPANY,
          membershipId: "m-2",
          roleId: ADMIN_ROLE,
          ownerRoleId: OWNER_ROLE,
          actorUserId: OWNER_USER,
          ...input,
        },
      ),
    disable: (input = {}) =>
      DisablePermission.execute(companyPermissions, CATALOG, {
        companyId: COMPANY,
        permissionKey: "inventory.stock.transfer",
        ...input,
      }),
    enable: (input = {}) =>
      EnablePermission.execute(companyPermissions, CATALOG, {
        companyId: COMPANY,
        permissionKey: "inventory.stock.transfer",
        ...input,
      }),
  };
}

/** Un rol que los dos actores tienen, para pruebas de nombres y de compania. */
export function aCompanyRole(companyId, name, permissionKeys = ["inventory.stock.read"]) {
  return buildRole({ id: `${companyId}-${name}`, companyId, name, permissionKeys });
}
