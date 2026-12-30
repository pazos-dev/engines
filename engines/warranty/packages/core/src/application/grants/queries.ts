import {
  CounterpartyId,
  DirectionRules,
  GrantId,
  GrantRules,
  PhysicalReference,
  SellableId,
  UnitId,
} from "../../domain/index.js";
import type { Direction, GrantOrigin, WarrantyGrant } from "../../domain/index.js";
import { runWithReadSnapshot } from "../shared/ports.js";
import { GrantApplicationError } from "./errors.js";
import { grantCoverageToDto, grantToDto, resolveCoverageState } from "./mappers.js";
import type { GrantListCriteria, WarrantyGrantStore } from "./ports.js";
import type {
  GetCoverageInput,
  GrantCoverageDto,
  GrantDto,
  GrantSearchFilter,
  ListCoverageFilter,
  ListExpiringGrantsInput,
  ListGrantsFilter,
} from "./dto.js";

/** Consultas de garantias: cobertura derivada, vigencias, unidades y filtros de lectura. */
export class GrantQueries {
  readonly #store: WarrantyGrantStore;

  constructor(store: WarrantyGrantStore) {
    this.#store = store;
  }

  async getGrant(grantIdInput: string): Promise<GrantDto | null> {
    const grantId = GrantId.from(grantIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const grant = await this.#store.grants.findById(grantId);
      return grant === null ? null : grantToDto(grant);
    });
  }

  async getCoverage(input: GetCoverageInput): Promise<GrantCoverageDto | null> {
    if (!isObject(input)) {
      throw GrantApplicationError.invalidQuery("getCoverage input must be an object");
    }
    const grantId = GrantId.from(input.grantId);
    const at = parseQueryInstant(input.at, "at");
    return runWithReadSnapshot(this.#store, () => loadGrantCoverage(this.#store, grantId, at));
  }

  async listGrants(filter: ListGrantsFilter = {}): Promise<readonly GrantDto[]> {
    if (!isObject(filter)) {
      throw GrantApplicationError.invalidQuery("listGrants filter must be an object");
    }
    const criteria = toCriteria(filter);
    const status = filter.status === undefined ? undefined : GrantRules.parseStatus(filter.status);
    if (status !== undefined && filter.at === undefined) {
      throw GrantApplicationError.invalidQuery("listGrants status filter requires an at instant");
    }
    const at = filter.at === undefined ? undefined : parseQueryInstant(filter.at, "at");
    return runWithReadSnapshot(this.#store, async () => {
      const grants = await this.#store.grants.list(criteria);
      if (at === undefined) {
        return grants.map((grant) => grantToDto(grant));
      }
      const matched: WarrantyGrant[] = [];
      for (const grant of grants) {
        const lifecycle = await this.#store.lifecycle.load(grant.id);
        if (status !== undefined) {
          const slices = await this.#store.lifecycle.listInvoiceSlices(grant.id);
          const executions = await this.#store.claims.listExecutionsByGrant(grant.id);
          if (resolveCoverageState(grant, lifecycle, at, slices, executions).status !== status) {
            continue;
          }
        }
        matched.push(grant);
      }
      return matched.map((grant) => grantToDto(grant));
    });
  }

  async listCoverage(filter: ListCoverageFilter): Promise<readonly GrantCoverageDto[]> {
    if (!isObject(filter)) {
      throw GrantApplicationError.invalidQuery("listCoverage filter must be an object");
    }
    const at = parseQueryInstant(filter.at, "at");
    const status = filter.status === undefined ? undefined : GrantRules.parseStatus(filter.status);
    const criteria = toCriteria(filter);
    return runWithReadSnapshot(this.#store, async () => {
      const grants = await this.#store.grants.list(criteria);
      const rows: GrantCoverageDto[] = [];
      for (const grant of grants) {
        const lifecycle = await this.#store.lifecycle.load(grant.id);
        const slices = await this.#store.lifecycle.listInvoiceSlices(grant.id);
        const executions = await this.#store.claims.listExecutionsByGrant(grant.id);
        if (
          status !== undefined &&
          resolveCoverageState(grant, lifecycle, at, slices, executions).status !== status
        ) {
          continue;
        }
        const reservations = await this.#store.claims.listReservationsByGrant(grant.id);
        rows.push(grantCoverageToDto(grant, lifecycle, at, slices, reservations, executions));
      }
      return rows;
    });
  }

  async listExpiringGrants(input: ListExpiringGrantsInput): Promise<readonly GrantCoverageDto[]> {
    if (!isObject(input)) {
      throw GrantApplicationError.invalidQuery("listExpiringGrants input must be an object");
    }
    const from = parseQueryInstant(input.from, "from");
    const to = parseQueryInstant(input.to, "to");
    if (from.getTime() > to.getTime()) {
      throw GrantApplicationError.invalidQuery("from must not be after to");
    }
    const at = parseQueryInstant(input.at, "at");
    const criteria = toCriteria(input);
    return runWithReadSnapshot(this.#store, async () => {
      const grants = await this.#store.grants.list(criteria);
      const rows: GrantCoverageDto[] = [];
      for (const grant of grants) {
        const lifecycle = await this.#store.lifecycle.load(grant.id);
        const slices = await this.#store.lifecycle.listInvoiceSlices(grant.id);
        const executions = await this.#store.claims.listExecutionsByGrant(grant.id);
        const state = resolveCoverageState(grant, lifecycle, at, slices, executions);
        if (
          state.status === "cancelled" ||
          state.status === "terminated" ||
          state.status === "replaced" ||
          state.endsAt === undefined
        ) {
          continue;
        }
        const endsAt = state.endsAt.getTime();
        if (endsAt < from.getTime() || endsAt > to.getTime()) {
          continue;
        }
        const reservations = await this.#store.claims.listReservationsByGrant(grant.id);
        rows.push(grantCoverageToDto(grant, lifecycle, at, slices, reservations, executions));
      }
      return rows;
    });
  }

  async findGrantsByUnit(unitIdInput: string): Promise<readonly GrantDto[]> {
    const unitId = UnitId.from(unitIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const grants = await this.#store.grants.list({ unitId });
      return grants.map((grant) => grantToDto(grant));
    });
  }

  async findGrantsByPhysicalReference(
    typeInput: string,
    valueInput: string,
  ): Promise<readonly GrantDto[]> {
    const physicalReference = PhysicalReference.from({ type: typeInput, value: valueInput });
    return runWithReadSnapshot(this.#store, async () => {
      const grants = await this.#store.grants.list({ physicalReference });
      return grants.map((grant) => grantToDto(grant));
    });
  }
}

/**
 * Computa la cobertura de un grant sobre los repositorios del store. Se usa desde queries dentro
 * de una instantanea de lectura y desde comandos que ya corren en su propia transaccion.
 */
export async function loadGrantCoverage(
  store: WarrantyGrantStore,
  grantId: GrantId,
  at: Date,
): Promise<GrantCoverageDto | null> {
  const grant = await store.grants.findById(grantId);
  if (grant === null) return null;
  const lifecycle = await store.lifecycle.load(grantId);
  const slices = await store.lifecycle.listInvoiceSlices(grantId);
  const reservations = await store.claims.listReservationsByGrant(grantId);
  const executions = await store.claims.listExecutionsByGrant(grantId);
  return grantCoverageToDto(grant, lifecycle, at, slices, reservations, executions);
}

function toCriteria(filter: GrantSearchFilter): GrantListCriteria {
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

function parseQueryInstant(value: unknown, field: string): Date {
  if (typeof value !== "string") {
    throw GrantApplicationError.invalidQuery(`${field} must be an ISO UTC instant`);
  }
  return GrantRules.requireInstant(value, () =>
    GrantApplicationError.invalidQuery(`${field} must be an ISO UTC instant`),
  );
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
