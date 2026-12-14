import assert from "node:assert/strict";
import test from "node:test";

import * as identityPostgres from "../dist/index.js";

// La lista crece con la segunda mitad de T14: un simbolo exportado sin declarar aca rompe esta prueba.
test("the package exposes exactly the intended public surface", () => {
  assert.deepEqual(Object.keys(identityPostgres).toSorted(), [
    "COMPANY_LOCK_SQL",
    "CompanyNotLockableError",
    "ConsumptionNotDecidedError",
    "PgCompanyPermissionRepository",
    "PgCompanyRepository",
    "PgCompanyUnitOfWork",
    "PgCredentialRepository",
    "PgDatabase",
    "PgIdentityChallengeRepository",
    "PgInvitationRepository",
    "PgMembershipRepository",
    "PgPendingInvitationReader",
    "PgRoleRepository",
    "PgSessionRepository",
    "PgUserRepository",
    "RecordVanishedError",
    "SCHEMA_DIRECTORY",
    "SCHEMA_DOMAINS",
    "SCHEMA_FILE_PATTERN",
    "SCHEMA_FUNCTIONS",
    "SCHEMA_TABLES",
    "SchemaError",
    "createSchema",
    "dropSchema",
    "readSchema",
    "teardownStatements",
  ]);
});
