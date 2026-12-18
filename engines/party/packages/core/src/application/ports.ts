import type { FiscalIdentification, Party, PartyId } from "../domain/index.js";

/** Filtros y paginacion del buscador de terceros; el cursor ya viene decodificado al adaptador. */
export interface PartySearchQuery {
  readonly name?: string;
  readonly taxId?: FiscalIdentification;
  readonly includeInactive?: boolean;
  readonly limit: number;
  readonly cursor?: PartyId;
}

export interface PartyPage {
  readonly items: readonly Party[];
  readonly nextCursor: PartyId | null;
}

/** Puerto de persistencia del tercero; lo implementan el adaptador en memoria y Postgres. */
export interface PartyRepository {
  save(party: Party): Promise<void>;
  findById(id: PartyId): Promise<Party | null>;
  findByIds(ids: readonly PartyId[]): Promise<readonly Party[]>;
  search(query: PartySearchQuery): Promise<PartyPage>;
}
