import ApplicationError from "../shared/applicationError.js";

/** El servicio que pide el caso de uso no existe. */
export class ServiceNotFoundError extends ApplicationError {
  readonly code = "SERVICE_NOT_FOUND";

  constructor(
    readonly serviceId: string,
    options?: ErrorOptions,
  ) {
    super(`No existe el servicio ${serviceId}`, options);
  }
}

/** El servicio que se quiere dar de alta ya existe. */
export class ServiceAlreadyExistsError extends ApplicationError {
  readonly code = "SERVICE_ALREADY_EXISTS";

  constructor(
    readonly serviceId: string,
    options?: ErrorOptions,
  ) {
    super(`Ya existe el servicio ${serviceId}`, options);
  }
}
