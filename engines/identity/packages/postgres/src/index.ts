// Adaptador PostgreSQL del motor de identidad.
//
// Estado: T14 de `odd/tasks/identity-engine.md`, las dos mitades. Publica el esquema canonico de D11 con
// las claves compuestas de D35, su creacion y su teardown, los repositorios de cada puerto del core y la
// unidad de trabajo por compania que toma `SELECT id FROM company WHERE id = $1 FOR UPDATE` antes del
// trabajo (D16, D24). El paquete nunca crea el esquema al importarse.
//
// Lo que **no** esta aca, a proposito: `SeatLimitReader` (el plan vive en el host, D18), `syncPermissions`
// y el almacen de idempotencia de D43 (necesitan decisiones que el plan todavia no toma).
export {
  createSchema,
  dropSchema,
  readSchema,
  SCHEMA_DIRECTORY,
  SCHEMA_DOMAINS,
  SCHEMA_FILE_PATTERN,
  SCHEMA_FUNCTIONS,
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

export * from "./pg/index.js";
export * from "./user/index.js";
export * from "./credential/index.js";
export * from "./session/index.js";
export * from "./company/index.js";
export * from "./membership/index.js";
export * from "./role/index.js";
export * from "./invitation/index.js";
export * from "./challenge/index.js";
export * from "./company-permission/index.js";
