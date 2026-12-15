import { CompanyMemberships, OwnershipRules } from "../../domain/membership/index.js";
import type { Membership } from "../../domain/membership/index.js";
import type { CompanyId, RoleId, UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";
import type { CompanyOwnerRoleReader, MembershipRepository } from "../company/index.js";
import type { UserRepository } from "./ports.js";

/** La lista de companias a bloquear cambio entre la lectura previa y el lock: hay que reintentar. */
export class OwnershipLockScopeChangedError extends Error {
  constructor() {
    super("the companies owned by the user changed before the lock was taken");
    this.name = "OwnershipLockScopeChangedError";
  }
}

/** Las companias donde el usuario tiene una membresia activa con el rol owner, en orden estable. */
export async function ownedCompanyIds(
  memberships: MembershipRepository,
  owners: CompanyOwnerRoleReader,
  userId: UserId,
): Promise<readonly CompanyId[]> {
  const own = (await memberships.listByUser(userId))
    .filter((membership) => membership.isActive)
    .toSorted((left, right) => left.companyId.value.localeCompare(right.companyId.value));
  const companyIds: CompanyId[] = [];

  for (const membership of own) {
    const ownerRoleId = await owners.ownerRoleId(membership.companyId);

    if (!OwnershipRules.isOwner(membership, ownerRoleId)) {
      continue;
    }

    if (!companyIds.some((known) => known.equals(membership.companyId))) {
      companyIds.push(membership.companyId);
    }
  }

  return companyIds;
}

/**
 * Exige que suspender o eliminar a un usuario no deje ninguna compania sin owner usable (A4, D22,
 * T23/JD-A-002). Cuenta solo membresias owner activas cuyo usuario tambien este activo, y exige que
 * las companias involucradas ya esten bloqueadas en el orden company -> user.
 */
export async function assertNotLastActiveOwner(
  memberships: MembershipRepository,
  users: UserRepository,
  owners: CompanyOwnerRoleReader,
  userId: UserId,
  lockedCompanyIds: readonly CompanyId[],
  reject: (companyId: CompanyId) => Error,
): Promise<void> {
  const own = (await memberships.listByUser(userId))
    .filter((membership) => membership.isActive)
    .toSorted((left, right) => left.companyId.value.localeCompare(right.companyId.value));
  const target = await users.findById(userId);

  if (target === null) {
    return;
  }

  for (const membership of own) {
    const ownerRoleId = await owners.ownerRoleId(membership.companyId);

    if (!OwnershipRules.isOwner(membership, ownerRoleId)) {
      continue;
    }

    if (!lockedCompanyIds.some((companyId) => companyId.equals(membership.companyId))) {
      throw new OwnershipLockScopeChangedError();
    }

    const companyRows = await memberships.listByCompany(membership.companyId);
    const inactiveUserIds = await inactiveUsersOf(
      memberships,
      users,
      membership.companyId,
      companyRows,
      ownerRoleId,
      target,
      userId,
    );
    const collection = new CompanyMemberships({
      memberships: companyRows,
      ownerRoleId,
      ...(inactiveUserIds.length === 0 ? {} : { inactiveUserIds }),
    });
    const targetMembership = companyRows.find((known) => known.userId.equals(userId));

    const [soleOwner] = collection.activeOwners;

    if (
      targetMembership !== undefined &&
      collection.activeOwners.length === 1 &&
      soleOwner !== undefined &&
      soleOwner.id.equals(targetMembership.id)
    ) {
      throw reject(membership.companyId);
    }
  }
}

async function inactiveUsersOf(
  memberships: MembershipRepository,
  users: UserRepository,
  companyId: CompanyId,
  companyRows: readonly Membership[],
  ownerRoleId: RoleId,
  target: User,
  targetUserId: UserId,
): Promise<readonly UserId[]> {
  if (memberships.inactiveUserIdsByCompany !== undefined) {
    return memberships.inactiveUserIdsByCompany(companyId);
  }

  const inactive: UserId[] = [];

  for (const row of companyRows) {
    if (!row.isActive || !row.hasRole(ownerRoleId)) {
      continue;
    }

    if (row.userId.equals(targetUserId)) {
      if (!target.isActive) {
        inactive.push(row.userId);
      }

      continue;
    }

    const other = await users.findById(row.userId);

    if (other === null || !other.isActive) {
      inactive.push(row.userId);
    }
  }

  return inactive;
}
