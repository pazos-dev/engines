import type { Party, PartyId } from "../../domain/index.js";
import { PartyApplicationError } from "../../application/errors.js";
import type { PartyPage, PartyRepository, PartySearchQuery } from "../../application/ports.js";

/** Adaptador en memoria del puerto de terceros; replica el contrato sin RLS. */
export class InMemoryPartyRepository implements PartyRepository {
  readonly #parties = new Map<string, Party>();

  async save(party: Party): Promise<void> {
    for (const other of this.#parties.values()) {
      if (other.id.value !== party.id.value && other.taxId.equals(party.taxId)) {
        throw PartyApplicationError.taxIdTaken();
      }
    }
    this.#parties.set(party.id.value, party);
  }

  async findById(id: PartyId): Promise<Party | null> {
    return this.#parties.get(id.value) ?? null;
  }

  async findByIds(ids: readonly PartyId[]): Promise<readonly Party[]> {
    const found: Party[] = [];
    for (const id of ids) {
      const party = this.#parties.get(id.value);
      if (party !== undefined) found.push(party);
    }
    return found;
  }

  async search(query: PartySearchQuery): Promise<PartyPage> {
    const needle = query.name?.toLowerCase();
    const items = [...this.#parties.values()]
      .filter((party) => (query.includeInactive ?? false) || party.active)
      .filter((party) => needle === undefined || party.name.toLowerCase().includes(needle))
      .filter((party) => query.taxId === undefined || party.taxId.equals(query.taxId))
      .filter((party) => query.cursor === undefined || party.id.value > query.cursor.value)
      .toSorted((left, right) =>
        left.id.value < right.id.value ? -1 : left.id.value > right.id.value ? 1 : 0,
      );

    const page = items.slice(0, query.limit);
    const last = page.at(-1);
    const nextCursor = items.length > query.limit && last !== undefined ? last.id : null;
    return { items: page, nextCursor };
  }
}
