import { DomainError } from "../shared/index.js";

/** Errores de configuracion y versionado de definiciones tributarias por empresa. */
export class TaxDefinitionError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(): TaxDefinitionError {
    return new TaxDefinitionError(
      "tax definition id must be a non-empty string",
      "InvalidTaxDefinitionIdError",
    );
  }

  static invalidCode(): TaxDefinitionError {
    return new TaxDefinitionError(
      "tax definition code must be a non-empty string",
      "InvalidTaxDefinitionCodeError",
    );
  }

  static invalidName(): TaxDefinitionError {
    return new TaxDefinitionError(
      "tax definition name must be a non-empty string",
      "InvalidTaxDefinitionNameError",
    );
  }

  static invalidRate(): TaxDefinitionError {
    return new TaxDefinitionError(
      "tax definition rate must be a non-negative Decimal",
      "InvalidTaxDefinitionRateError",
    );
  }

  static invalidTreatment(): TaxDefinitionError {
    return new TaxDefinitionError(
      "tax definition purchaseTreatment must be credit or cost",
      "InvalidTaxDefinitionTreatmentError",
    );
  }

  static invalidVersion(): TaxDefinitionError {
    return new TaxDefinitionError(
      "tax definition version must be a positive integer",
      "InvalidTaxDefinitionVersionError",
    );
  }

  static duplicateId(id: string): TaxDefinitionError {
    return new TaxDefinitionError(
      `a tax definition with id ${id} already exists in this company`,
      "TaxDefinitionIdExistsError",
    );
  }

  static duplicateVersion(code: string, version: number): TaxDefinitionError {
    return new TaxDefinitionError(
      `tax definition ${code} already has version ${String(version)} in this company`,
      "TaxDefinitionVersionExistsError",
    );
  }

  static validityOverlap(code: string): TaxDefinitionError {
    return new TaxDefinitionError(
      `the validity window overlaps another version of tax definition ${code}`,
      "TaxValidityOverlapError",
    );
  }
}

/** Errores de la configuracion de politica de redondeo por tipo de documento. */
export class RoundingPolicySettingError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidDocumentType(): RoundingPolicySettingError {
    return new RoundingPolicySettingError(
      "documentType must be a non-empty string",
      "InvalidDocumentTypeError",
    );
  }

  static invalidPolicy(): RoundingPolicySettingError {
    return new RoundingPolicySettingError(
      "rounding policy must be a RoundingPolicy",
      "InvalidRoundingPolicySettingError",
    );
  }
}
