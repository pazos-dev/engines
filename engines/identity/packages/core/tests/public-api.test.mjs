import assert from "node:assert/strict";
import test from "node:test";

import * as identity from "../dist/index.js";

// La lista crece con cada tarea: un simbolo exportado sin declarar aca rompe esta prueba.
test("the package exposes exactly the intended public surface", () => {
  assert.deepEqual(Object.keys(identity).toSorted(), [
    "Company",
    "CompanyError",
    "CompanyId",
    "CompanyIdError",
    "CompanyMemberships",
    "CompanySettings",
    "CompanySettingsError",
    "DomainError",
    "Email",
    "EmailError",
    "Invitation",
    "InvitationError",
    "InvitationId",
    "InvitationIdError",
    "Membership",
    "MembershipError",
    "MembershipId",
    "MembershipIdError",
    "OwnershipError",
    "PermissionCatalog",
    "PermissionCatalogError",
    "PermissionKey",
    "PermissionKeyError",
    "Role",
    "RoleError",
    "RoleId",
    "RoleIdError",
    "Slug",
    "SlugError",
    "User",
    "UserError",
    "UserId",
    "UserIdError",
    "UserSettings",
    "UserSettingsError",
    "resolveEffectivePermissions",
  ]);
});
