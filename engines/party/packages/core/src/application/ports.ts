import type { FiscalIdentification, Party, PartyId, PartyRole } from "../domain/index.js";

/** Filtros y paginacion del buscador de terceros; el cursor ya viene decodificado al adaptador. */
export interface PartySearchQuery {
  readonly name?: string;
  readonly taxId?: FiscalIdentification;
  readonly role?: PartyRole;
  readonly includeInactive?: boolean;
  readonly limit: number;
  readonly cursor?: PartyId;
}

export interface PartyPage {
  readonly items: readonly Party[];
  readonly nextCursor: PartyId | null;
}

/** El tercero guardado con su revision optimista: la revision cubre al agregado entero. */
export interface PartyState {
  readonly party: Party;
  readonly revision: number;
}

/**
 * Puerto de persistencia del tercero; lo implementan el adaptador en memoria y Postgres.
 *
 * `insert` da de alta en revision 1 y rechaza un id existente (`PartyAlreadyExistsError`) o una
 * identificacion fiscal duplicada (`PartyTaxIdTakenError`). `update` reemplaza la fila en
 * `expectedRevision + 1` y rechaza si no existe (`PartyNotFoundError`) o si otro escritor la movio
 * (`PartyStaleError`).
 */
export interface PartyRepository {
  insert(party: Party): Promise<void>;
  update(party: Party, expectedRevision: number): Promise<void>;
  stateOf(id: PartyId): Promise<PartyState | null>;
  findById(id: PartyId): Promise<Party | null>;
  findByIds(ids: readonly PartyId[]): Promise<readonly Party[]>;
  search(query: PartySearchQuery): Promise<PartyPage>;
}
