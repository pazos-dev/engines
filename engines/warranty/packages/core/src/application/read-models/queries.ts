import type { WarrantyFactStore } from "../inbox/ports.js";
import type { WarrantyPolicyStore } from "../policies/ports.js";
import { runWithReadSnapshot } from "../shared/ports.js";
import type { WarrantyReadModel } from "./ports.js";
import type {
  ApplicablePoliciesQuery,
  ListClaimsQuery,
  ListCoverageQuery,
  ListExpiringGrantsQuery,
  ListGrantsQuery,
  ListPoliciesQuery,
} from "./dto.js";

export interface WarrantyEngineStore extends WarrantyPolicyStore, WarrantyFactStore {
  readonly readModels: WarrantyReadModel;
}

/** Punto de entrada de las consultas paginadas sobre el store acotado a la empresa del ambito. */
export class ReadModelQueries {
  readonly #store: WarrantyEngineStore;

  constructor(store: WarrantyEngineStore) {
    this.#store = store;
  }

  listPolicies(filter: ListPoliciesQuery = {}) {
    return runWithReadSnapshot(this.#store, () => this.#store.readModels.listPolicies(filter));
  }

  getApplicablePolicies(input: ApplicablePoliciesQuery) {
    return runWithReadSnapshot(this.#store, () =>
      this.#store.readModels.getApplicablePolicies(input),
    );
  }

  listGrants(filter: ListGrantsQuery = {}) {
    return runWithReadSnapshot(this.#store, () => this.#store.readModels.listGrants(filter));
  }

  listCoverage(filter: ListCoverageQuery) {
    return runWithReadSnapshot(this.#store, () => this.#store.readModels.listCoverage(filter));
  }

  listExpiringGrants(input: ListExpiringGrantsQuery) {
    return runWithReadSnapshot(this.#store, () => this.#store.readModels.listExpiringGrants(input));
  }

  listClaims(filter: ListClaimsQuery = {}) {
    return runWithReadSnapshot(this.#store, () => this.#store.readModels.listClaims(filter));
  }
}
