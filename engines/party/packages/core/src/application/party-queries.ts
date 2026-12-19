import {
  FiscalIdentification,
  PartyId,
  type FiscalIdentificationJSON,
  type Party,
  type PartyRole,
  type PartySnapshot,
} from "../domain/index.js";
import { decodePartyCursor, encodePartyCursor } from "./cursor.js";
import { PartyApplicationError } from "./errors.js";
import type { PartyRepository, PartyState } from "./ports.js";

export interface SearchPartiesInput {
  readonly name?: string;
  readonly taxId?: FiscalIdentificationJSON;
  readonly role?: PartyRole;
  readonly includeInactive?: boolean;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface PartySearchResult {
  readonly items: readonly Party[];
  readonly nextCursor: string | null;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/** Consultas de terceros: por id, busqueda paginada y snapshots para documentos. */
export class PartyQueries {
  readonly #repository: PartyRepository;

  constructor(repository: PartyRepository) {
    this.#repository = repository;
  }

  async byId(id: PartyId | string): Promise<PartyState> {
    const partyId = toId(id);
    const state = await this.#repository.stateOf(partyId);
    if (state === null) throw PartyApplicationError.notFound(partyId.value);
    return state;
  }

  async search(input: SearchPartiesInput = {}): Promise<PartySearchResult> {
    if (typeof input !== "object" || input === null) {
      throw PartyApplicationError.invalidQuery("search input must be an object");
    }

    const limit = input.limit ?? DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw PartyApplicationError.invalidQuery(
        `limit must be an integer between 1 and ${MAX_LIMIT}`,
      );
    }

    let name: string | undefined;
    if (input.name !== undefined) {
      if (typeof input.name !== "string" || input.name.trim().length === 0) {
        throw PartyApplicationError.invalidQuery("name filter must be a non-empty string");
      }
      name = input.name.trim();
    }

    let taxId: FiscalIdentification | undefined;
    if (input.taxId !== undefined) {
      taxId = FiscalIdentification.create(input.taxId);
    }

    if (input.includeInactive !== undefined && typeof input.includeInactive !== "boolean") {
      throw PartyApplicationError.invalidQuery("includeInactive must be a boolean");
    }

    let role: PartyRole | undefined;
    if (input.role !== undefined) {
      if (input.role !== "customer" && input.role !== "supplier") {
        throw PartyApplicationError.invalidQuery("role must be customer or supplier");
      }
      role = input.role;
    }

    let cursor: PartyId | undefined;
    if (input.cursor !== undefined && input.cursor !== null) {
      cursor = decodePartyCursor(input.cursor);
    }

    const page = await this.#repository.search({
      limit,
      ...(name !== undefined ? { name } : {}),
      ...(taxId !== undefined ? { taxId } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(input.includeInactive !== undefined ? { includeInactive: input.includeInactive } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });

    return {
      items: page.items,
      nextCursor: page.nextCursor === null ? null : encodePartyCursor(page.nextCursor),
    };
  }

  async snapshot(id: PartyId | string): Promise<PartySnapshot> {
    return (await this.byId(id)).party.snapshot();
  }

  async snapshots(ids: readonly (PartyId | string)[]): Promise<readonly PartySnapshot[]> {
    if (!Array.isArray(ids)) {
      throw PartyApplicationError.invalidQuery("snapshot ids must be a list");
    }

    const partyIds = ids.map((id) => toId(id));
    const found = await this.#repository.findByIds(partyIds);
    const byId = new Map(found.map((party) => [party.id.value, party]));

    return partyIds.map((partyId) => {
      const party = byId.get(partyId.value);
      if (party === undefined) throw PartyApplicationError.notFound(partyId.value);
      return party.snapshot();
    });
  }
}

function toId(value: PartyId | string): PartyId {
  return value instanceof PartyId ? value : PartyId.from(value);
}
