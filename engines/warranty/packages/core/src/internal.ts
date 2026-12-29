// Barrel interno del paquete (subpath tecnico ./internal para adaptador PostgreSQL hermano y
// tests del monorepo; no es API publica de la raiz): dominio, aplicacion, memoria y helpers.
export * from "./domain/index.js";
export * from "./application/index.js";
export * from "./adapters/memory/index.js";
