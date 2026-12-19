import { foldPartyName } from "../../domain/index.js";
import type { Party, PartyId } from "../../domain/index.js";
import { PartyApplicationError } from "../../application/errors.js";
import type {
  PartyPage,
  PartyRepository,
  PartySearchQuery,
  PartyState,
} from "../../application/ports.js";

interface StoredParty {
  readonly party: Party;
  readonly revision: number;
}

/** Adaptador en memoria del puerto de terceros; replica el contrato sin RLS. */
export class InMemoryPartyRepository implements PartyRepository {
  readonly #stored = new Map<string, StoredParty>();

  async insert(party: Party): Promise<void> {
    if (this.#stored.has(party.id.value)) {
      throw PartyApplicationError.alreadyExists(party.id.value);
    }
    this.#ensureTaxIdAvailable(party);
    this.#stored.set(party.id.value, { party, revision: 1 });
  }

  async update(party: Party, expectedRevision: number): Promise<void> {
    const current = this.#stored.get(party.id.value);
    if (current === undefined) throw PartyApplicationError.notFound(party.id.value);
    if (current.revision !== expectedRevision) {
      throw PartyApplicationError.staleRevision(party.id.value, expectedRevision);
    }
    this.#ensureTaxIdAvailable(party);
    this.#stored.set(party.id.value, { party, revision: current.revision + 1 });
  }

  async stateOf(id: PartyId): Promise<PartyState | null> {
    const current = this.#stored.get(id.value);
    return current === undefined ? null : { party: current.party, revision: current.revision };
  }

  async findById(id: PartyId): Promise<Party | null> {
    return this.#stored.get(id.value)?.party ?? null;
  }

  async findByIds(ids: readonly PartyId[]): Promise<readonly Party[]> {
    const found: Party[] = [];
    for (const id of ids) {
      const party = this.#stored.get(id.value)?.party;
      if (party !== undefined) found.push(party);
    }
    return found;
  }

  async search(query: PartySearchQuery): Promise<PartyPage> {
    const needle = query.name === undefined ? undefined : foldPartyName(query.name);
    const items = [...this.#stored.values()]
      .map((stored) => stored.party)
      .filter((party) => (query.includeInactive ?? false) || party.active)
      .filter((party) => needle === undefined || foldPartyName(party.name).includes(needle))
      .filter((party) => query.taxId === undefined || party.taxId.equals(query.taxId))
      .filter((party) => query.role === undefined || party.hasRole(query.role))
      .filter((party) => query.cursor === undefined || compareIds(party.id, query.cursor) > 0)
      .toSorted((left, right) => compareIds(left.id, right.id));

    const page = items.slice(0, query.limit);
    const last = page.at(-1);
    const nextCursor = items.length > query.limit && last !== undefined ? last.id : null;
    return { items: page, nextCursor };
  }

  #ensureTaxIdAvailable(party: Party): void {
    for (const stored of this.#stored.values()) {
      if (stored.party.id.value !== party.id.value && stored.party.taxId.equals(party.taxId)) {
        throw PartyApplicationError.taxIdTaken();
      }
    }
  }
}

/** Orden por punto de codigo, igual que el `collate "C"` de Postgres sobre UTF-8. */
function compareIds(left: PartyId, right: PartyId): number {
  const leftPoints = Array.from(left.value, (char) => char.codePointAt(0) ?? 0);
  const rightPoints = Array.from(right.value, (char) => char.codePointAt(0) ?? 0);
  const shared = Math.min(leftPoints.length, rightPoints.length);

  for (let index = 0; index < shared; index += 1) {
    const leftPoint = leftPoints[index] ?? 0;
    const rightPoint = rightPoints[index] ?? 0;
    if (leftPoint !== rightPoint) return leftPoint - rightPoint;
  }
  return leftPoints.length - rightPoints.length;
}
