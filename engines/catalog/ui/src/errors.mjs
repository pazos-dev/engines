// Errores de la API con nombre y codigo estables para la respuesta uniforme.

export function codedError(name, code, message) {
  const error = new Error(message);
  error.name = name;
  error.code = code;
  return error;
}

function withStatus(error, status) {
  error.status = status;
  return error;
}

export const invalidJsonError = (detail) => codedError("InvalidJsonError", "INVALID_JSON", detail);

export const invalidBodyError = (detail) => codedError("InvalidBodyError", "INVALID_BODY", detail);

export const seedInvalidError = (detail) => codedError("SeedInvalidError", "SEED_INVALID", detail);

export const serviceNotFoundError = (id) =>
  codedError("ServiceNotFoundError", "SERVICE_NOT_FOUND", `No existe el servicio ${id}`);

export const routeNotFoundError = (method, path) =>
  withStatus(
    codedError("RouteNotFoundError", "ROUTE_NOT_FOUND", `No existe la ruta ${method} ${path}`),
    404,
  );

export const methodNotAllowedError = (method, path) =>
  withStatus(
    codedError(
      "MethodNotAllowedError",
      "METHOD_NOT_ALLOWED",
      `Método ${method} no soportado en ${path}`,
    ),
    405,
  );
