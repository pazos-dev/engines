// Adaptador PostgreSQL del motor de identidad.
//
// Estado: T16 de `odd/tasks/identity-production-audit.md` (S19/A12) sobre la base implementada hasta T15.
// Publica el esquema canonico de D11 con las claves compuestas de D35, su creacion y teardown, las
// migraciones versionadas (`migrateSchema`), los repositorios de cada puerto del core, las unidades de
// trabajo con bloqueo (compania D16/D24, usuario S7 y catalogo D28/D42), la sincronizacion idempotente de
// permisos, la lectura agregada de permisos efectivos, auditoria, idempotencia y mantenimiento. El
// paquete nunca crea ni migra el esquema al importarse.
//
// Lo que **no** esta aca, a proposito: `SeatLimitReader` (el plan vive en el host, D18) y
// `CompanyOwnerRoleReader` (el id del rol owner de la plantilla lo resuelve el host, D23).
export {
  createSchema,
  dropSchema,
  readSchema,
  SCHEMA_DIRECTORY,
  SCHEMA_DOMAINS,
  SCHEMA_FILE_PATTERN,
  SCHEMA_FUNCTIONS,
  SCHEMA_MIGRATION_TABLE,
  SCHEMA_TABLES,
  SchemaError,
  teardownStatements,
} from "./schema.js";
export type {
  CreateSchemaOptions,
  Queryable,
  SchemaErrorCode,
  SchemaFile,
  SchemaTarget,
} from "./schema.js";
export { migrateSchema, SCHEMA_MIGRATIONS, SchemaMigrationError } from "./migrations/index.js";
export type { SchemaMigration, SchemaMigrationErrorCode } from "./migrations/index.js";

export * from "./pg/index.js";
export * from "./audit/index.js";
export * from "./idempotency/index.js";
export * from "./user/index.js";
export * from "./credential/index.js";
export * from "./session/index.js";
export * from "./company/index.js";
export * from "./membership/index.js";
export * from "./role/index.js";
export * from "./invitation/index.js";
export * from "./maintenance/index.js";
export * from "./challenge/index.js";
export * from "./company-permission/index.js";
export * from "./permission/index.js";
