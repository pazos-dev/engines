import { DomainError } from "../shared/errors/index.js";

/** Errores de las plantillas de trabajo. */
export class TemplateError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "template id must be a non-empty string"): TemplateError {
    return new TemplateError(message, "InvalidTemplateIdError");
  }

  static invalidName(message = "template name cannot be blank"): TemplateError {
    return new TemplateError(message, "InvalidTemplateNameError");
  }

  static invalidLines(message = "a template needs a list of lines"): TemplateError {
    return new TemplateError(message, "InvalidTemplateLinesError");
  }

  static invalidDuration(message = "estimated minutes must be a positive integer"): TemplateError {
    return new TemplateError(message, "InvalidTemplateDurationError");
  }

  static invalidActor(message = "actorId must be a non-empty string"): TemplateError {
    return new TemplateError(message, "InvalidTemplateActorError");
  }

  static invalidInstant(message = "template instants must be valid"): TemplateError {
    return new TemplateError(message, "InvalidTemplateInstantError");
  }

  static unknownVersion(message = "the template has no such version"): TemplateError {
    return new TemplateError(message, "UnknownTemplateVersionError");
  }

  static invalidLineIds(message = "line ids must match the template lines"): TemplateError {
    return new TemplateError(message, "InvalidTemplateLineIdsError");
  }

  static retired(message = "a retired template cannot change or be applied"): TemplateError {
    return new TemplateError(message, "TemplateRetiredError");
  }

  static staleVersion(expected: number, current: number): TemplateError {
    return new TemplateError(
      `expected template version ${expected} but it is ${current}`,
      "StaleTemplateVersionError",
    );
  }

  /** El repositorio rechazo el cambio y no informa la version que gano. */
  static lostChange(expected: number): TemplateError {
    return new TemplateError(
      `template version ${expected} is no longer current`,
      "StaleTemplateVersionError",
    );
  }
}
