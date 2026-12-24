import { CommercialCalculationError } from "./errors.js";
import { CalculationRules } from "./rules.js";
import type {
  TaxDefinitionDataInput,
  ValidatedTaxApplication,
  ValidatedTaxDefinition,
} from "./types.js";

const invalidTax = CommercialCalculationError.invalidTax;

/** Valida las aplicaciones de una linea y rechaza definiciones duplicadas o mal formadas. */
export function validateTaxApplications(input: unknown): readonly ValidatedTaxApplication[] {
  if (input === undefined || input === null) {
    return [];
  }
  if (!Array.isArray(input)) {
    throw invalidTax("taxes must be an array");
  }

  const seen = new Set<string>();
  const result: ValidatedTaxApplication[] = [];
  for (const entry of input) {
    if (typeof entry !== "object" || entry === null) {
      throw invalidTax("each tax application must be an object");
    }
    const candidate = entry as {
      readonly status?: unknown;
      readonly definition?: unknown;
    };
    if (
      candidate.status !== "taxed" &&
      candidate.status !== "exempt" &&
      candidate.status !== "notSubject"
    ) {
      throw invalidTax(`unsupported tax status ${String(candidate.status)}`);
    }
    if (typeof candidate.definition !== "object" || candidate.definition === null) {
      throw invalidTax("tax application needs a definition");
    }
    const definition = parseDefinition(candidate.definition as TaxDefinitionDataInput);
    if (seen.has(definition.taxDefinitionId)) {
      throw invalidTax(`duplicate tax definition ${definition.taxDefinitionId} on a line`);
    }
    seen.add(definition.taxDefinitionId);
    result.push({ status: candidate.status, definition });
  }
  return result;
}

function parseDefinition(input: TaxDefinitionDataInput): ValidatedTaxDefinition {
  const taxDefinitionId = CalculationRules.requireNonEmptyText(
    input.taxDefinitionId,
    "taxDefinitionId",
    invalidTax,
  );
  const code = CalculationRules.requireNonEmptyText(input.code, "tax code", invalidTax);
  const name = CalculationRules.requireNonEmptyText(input.name, "tax name", invalidTax);
  const rate = CalculationRules.requireNonNegativeRate(input.rate, "tax rate", invalidTax);
  const purchaseTreatment = input.purchaseTreatment;
  if (purchaseTreatment !== "credit" && purchaseTreatment !== "cost") {
    throw invalidTax(`unsupported purchase treatment ${String(purchaseTreatment)}`);
  }
  return { taxDefinitionId, code, name, rate, purchaseTreatment };
}

export function assertConsistentDefinitions(
  lines: readonly { readonly taxes: readonly ValidatedTaxApplication[] }[],
): void {
  const definitions = new Map<string, ValidatedTaxDefinition>();
  for (const line of lines) {
    for (const application of line.taxes) {
      const definition = application.definition;
      const known = definitions.get(definition.taxDefinitionId);
      if (known === undefined) {
        definitions.set(definition.taxDefinitionId, definition);
        continue;
      }
      if (
        known.code !== definition.code ||
        known.name !== definition.name ||
        !known.rate.equals(definition.rate) ||
        known.purchaseTreatment !== definition.purchaseTreatment
      ) {
        throw CommercialCalculationError.inconsistentTax(definition.taxDefinitionId);
      }
    }
  }
}
