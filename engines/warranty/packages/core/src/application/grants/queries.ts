import {
  CounterpartyId,
  DirectionRules,
  GrantId,
  GrantRules,
  PhysicalReference,
  SellableId,
  UnitId,
} from "../../domain/index.js";
import type { Direction, GrantOrigin } from "../../domain/index.js";
import { GrantApplicationError } from "./errors.js";
import { grantToDto } from "./mappers.js";
import type { GrantListCriteria, WarrantyGrantStore } from "./ports.js";
import type { GrantDto, ListGrantsFilter } from "./dto.js";

/** Consultas de garantias por identidad, unidad fisica y filtros basicos de lectura. */
export class GrantQueries {
  readonly #store: WarrantyGrantStore;

  constructor(store: WarrantyGrantStore) {
    this.#store = store;
  }

  async getGrant(grantIdInput: string): Promise<GrantDto | null> {
    const grantId = GrantId.from(grantIdInput);
    return this.#store.run(this.#store.scope, async () => {
      const grant = await this.#store.grants.findById(grantId);
      return grant === null ? null : grantToDto(grant);
    });
  }

  async listGrants(filter: ListGrantsFilter = {}): Promise<readonly GrantDto[]> {
    if (typeof filter !== "object" || filter === null || Array.isArray(filter)) {
      throw GrantApplicationError.invalidQuery("listGrants filter must be an object");
    }
    const criteria = toCriteria(filter);
    return this.#store.run(this.#store.scope, async () => {
      const grants = await this.#store.grants.list(criteria);
      return grants.map((grant) => grantToDto(grant));
    });
  }

  async findGrantsByUnit(unitIdInput: string): Promise<readonly GrantDto[]> {
    const unitId = UnitId.from(unitIdInput);
    return this.#store.run(this.#store.scope, async () => {
      const grants = await this.#store.grants.list({ unitId });
      return grants.map((grant) => grantToDto(grant));
    });
  }
}

function toCriteria(filter: ListGrantsFilter): GrantListCriteria {
  const direction: Direction | undefined =
    filter.direction === undefined ? undefined : DirectionRules.parse(filter.direction);
  const origin: GrantOrigin | undefined =
    filter.origin === undefined ? undefined : GrantRules.parseOrigin(filter.origin);
  const sourceDocumentId = optionalText(filter.sourceDocumentId, "sourceDocumentId");
  const physicalReference =
    filter.physicalReference === undefined
      ? undefined
      : PhysicalReference.from(filter.physicalReference);
  return {
    ...(direction !== undefined ? { direction } : {}),
    ...(filter.sellableId !== undefined ? { sellableId: SellableId.from(filter.sellableId) } : {}),
    ...(filter.counterpartyId !== undefined
      ? { counterpartyId: CounterpartyId.from(filter.counterpartyId) }
      : {}),
    ...(filter.unitId !== undefined ? { unitId: UnitId.from(filter.unitId) } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(sourceDocumentId !== undefined ? { sourceDocumentId } : {}),
    ...(physicalReference !== undefined ? { physicalReference } : {}),
  };
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw GrantApplicationError.invalidQuery(`${field} must be a non-empty string`);
  }
  return value;
}
