import assert from "node:assert/strict";
import test from "node:test";

import * as identityPostgres from "../dist/index.js";

// La lista crece con la segunda mitad de T14: un simbolo exportado sin declarar aca rompe esta prueba.
test("the package exposes exactly the intended public surface", () => {
  assert.deepEqual(Object.keys(identityPostgres).toSorted(), [
    "COMPANY_LOCK_SQL",
    "CompanyNotLockableError",
    "ConsumptionNotDecidedError",
    "DatabaseConfigurationError",
    "LockTimeoutError",
    "PgAuditWriter",
    "PgCompanyPermissionRepository",
    "PgCompanyRepository",
    "PgCompanyUnitOfWork",
    "PgCredentialRepository",
    "PgDatabase",
    "PgIdempotencyStore",
    "PgIdentityChallengeRepository",
    "PgInvitationRepository",
    "PgMaintenanceStore",
    "PgMembershipExistenceReader",
    "PgMembershipRepository",
    "PgPendingInvitationReader",
    "PgPermissionRepository",
    "PgPermissionUnitOfWork",
    "PgRoleRepository",
    "PgSeatUsageQueries",
    "PgSessionRepository",
    "PgUserRepository",
    "PgUserUnitOfWork",
    "RecordVanishedError",
    "SCHEMA_DIRECTORY",
    "SCHEMA_DOMAINS",
    "SCHEMA_FILE_PATTERN",
    "SCHEMA_FUNCTIONS",
    "SCHEMA_MIGRATIONS",
    "SCHEMA_MIGRATION_TABLE",
    "SCHEMA_TABLES",
    "SchemaError",
    "SchemaMigrationError",
    "StatementTimeoutError",
    "TransientDatabaseError",
    "USER_LOCK_SQL",
    "UserNotLockableError",
    "createSchema",
    "dropSchema",
    "migrateSchema",
    "readSchema",
    "teardownStatements",
  ]);
});
