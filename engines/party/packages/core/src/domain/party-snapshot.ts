import type { FiscalAddress } from "./fiscal-address.js";
import type { FiscalIdentification } from "./fiscal-identification.js";
import type { PartyId } from "./party-id.js";

export type PartyKind = "person" | "company";

/**
 * Lo que Billing congela al emitir: el tercero y su domicilio principal tal como estaban en ese
 * momento. Un cambio posterior del maestro no reescribe el documento.
 */
export interface PartySnapshot {
  readonly partyId: PartyId;
  readonly kind: PartyKind;
  readonly name: string;
  readonly taxId: FiscalIdentification;
  readonly fiscalAddress: FiscalAddress;
  readonly taxCondition?: string;
}
