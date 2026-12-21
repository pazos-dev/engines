import { RoundingPolicy } from "../calculation/index.js";
import { RoundingPolicySettingError } from "./errors.js";

/** Configuracion de redondeo por empresa y tipo de documento, inmutable. */
export class RoundingPolicySetting {
  readonly documentType: string;
  readonly policy: RoundingPolicy;

  constructor(documentType: unknown, policy: RoundingPolicy) {
    if (typeof documentType !== "string" || documentType.trim() === "") {
      throw RoundingPolicySettingError.invalidDocumentType();
    }
    if (!(policy instanceof RoundingPolicy)) {
      throw RoundingPolicySettingError.invalidPolicy();
    }
    this.documentType = documentType.trim();
    this.policy = policy;
    Object.freeze(this);
  }
}
