import { CompanyMemberships, OwnershipRules } from "../../domain/membership/index.js";
import type { CompanyId } from "../../domain/shared/index.js";
import type { UserId } from "../../domain/shared/index.js";
import type { CompanyOwnerRoleReader, MembershipRepository } from "../company/index.js";

/**
 * Exige que suspender o eliminar a un usuario no deje ninguna compania sin owner activo (A4, D22).
 *
 * El rol owner se identifica por id y el host lo resuelve por compania (`CompanyOwnerRoleReader`):
 * el motor no conoce roles por nombre (D23). Se revisan todas las membresias activas del usuario y,
 * cuando sostiene ownership en una compania, se cuenta la coleccion completa bajo la regla del
 * dominio; un ultimo owner activo rechaza la operacion antes de escribir nada.
 */
export async function assertNotLastActiveOwner(
  memberships: MembershipRepository,
  owners: CompanyOwnerRoleReader,
  userId: UserId,
  reject: (companyId: CompanyId) => Error,
): Promise<void> {
  const own = (await memberships.listByUser(userId))
    .filter((membership) => membership.isActive)
    .toSorted((left, right) => left.companyId.value.localeCompare(right.companyId.value));

  for (const membership of own) {
    const ownerRoleId = await owners.ownerRoleId(membership.companyId);

    if (!OwnershipRules.isOwner(membership, ownerRoleId)) {
      continue;
    }

    const collection = new CompanyMemberships({
      memberships: await memberships.listByCompany(membership.companyId),
      ownerRoleId,
    });

    if (OwnershipRules.isLastActiveOwner(membership, ownerRoleId, collection.activeOwners.length)) {
      throw reject(membership.companyId);
    }
  }
}
