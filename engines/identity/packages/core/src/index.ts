// Superficie publica de @pazos-dev/identity-core.
// El barril de application/ entra con la primera tarea que lo llena (T8): un barril sin simbolos no
// agrega nada y la regla del linter rechaza el export vacio que lo haria modulo.
export * from "./domain/index.js";
