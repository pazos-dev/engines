import type { PageRequest } from "../shared/pagination/page.js";
import type { ListPoliciesFilter, GetApplicablePoliciesInput } from "../policies/dto.js";
import type {
  ListGrantsFilter,
  ListCoverageFilter,
  ListExpiringGrantsInput,
} from "../grants/dto.js";
import type { ListClaimsFilter } from "../claims/dto.js";

export interface ListPoliciesQuery extends ListPoliciesFilter {
  readonly page?: PageRequest;
}

export interface ApplicablePoliciesQuery extends GetApplicablePoliciesInput {
  readonly page?: PageRequest;
}

export interface ListGrantsQuery extends ListGrantsFilter {
  readonly page?: PageRequest;
}

export interface ListCoverageQuery extends ListCoverageFilter {
  readonly page?: PageRequest;
}

export interface ListExpiringGrantsQuery extends ListExpiringGrantsInput {
  readonly page?: PageRequest;
}

export interface ListClaimsQuery extends Omit<ListClaimsFilter, "limit" | "offset"> {
  readonly page?: PageRequest;
}

export interface ReplacementHistoryQuery {
  readonly grantId?: string;
  readonly claimId?: string;
}
