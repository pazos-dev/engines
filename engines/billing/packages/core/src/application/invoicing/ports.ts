import type { RoundingPolicySetting, TaxDefinition } from "../../domain/index.js";

/** Definiciones tributarias de la empresa del ambito activo; solo se agregan versiones. */
export interface TaxDefinitionStore {
  register(definition: TaxDefinition): Promise<void>;
  list(): Promise<readonly TaxDefinition[]>;
  findValidByCode(code: string, at: Date): Promise<TaxDefinition | null>;
  findValidAt(at: Date): Promise<readonly TaxDefinition[]>;
}

/** Politica de redondeo configurada por tipo de documento en la empresa del ambito activo. */
export interface RoundingPolicyStore {
  set(setting: RoundingPolicySetting): Promise<void>;
  find(documentType: string): Promise<RoundingPolicySetting | null>;
  list(): Promise<readonly RoundingPolicySetting[]>;
}
