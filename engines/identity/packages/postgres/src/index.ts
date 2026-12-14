// Adaptador PostgreSQL del motor de identidad.
//
// Estado: primera mitad de T14 de `odd/tasks/identity-engine.md`. Publica el esquema canonico de D11
// con las claves compuestas de D35, su creacion y su teardown. Los repositorios, la unidad de trabajo
// con `FOR UPDATE` y `syncPermissions` son de la segunda mitad; este paquete nunca crea el esquema al
// importarse.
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
