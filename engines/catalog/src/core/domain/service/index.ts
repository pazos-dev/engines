export { default as Service } from "./service.js";
export type { ServiceData } from "./service.js";
export { default as ServiceVariant, resolveServiceVariant } from "./serviceVariant.js";
export type { ServiceVariantData, ServiceTargetValue } from "./serviceVariant.js";
export { InvalidServiceError, ServiceVariantAmbiguousError } from "./serviceErrors.js";
