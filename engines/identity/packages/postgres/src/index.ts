// Adaptador PostgreSQL del motor de identidad.
//
// Estado: T14 de `odd/tasks/identity-engine.md`, las dos mitades y la correccion de L33. Publica el
// esquema canonico de D11 con las claves compuestas de D35, su creacion y su teardown, los repositorios de
// cada puerto del core y las dos unidades de trabajo con bloqueo: la de compania, que toma `SELECT id FROM
// company WHERE id = $1 FOR UPDATE` antes del trabajo (D16, D24), y la de usuario, que hace lo mismo con
// `"user"` para serializar dos logins de la misma persona (S7). Tambien publica la sincronizacion
// idempotente del catalogo de permisos (D28, D42) y el almacen de claves de idempotencia (D43, S7,
// A7). El paquete nunca crea el esquema al importarse.
//
// Lo que **no** esta aca, a proposito: `SeatLimitReader` (el plan vive en el host, D18).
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
